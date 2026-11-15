#!/usr/bin/env bash
# 把界面部署到服务器上的站点目录（线上：dnd.memchip.cc，站点根目录）。
#
# 配置放在仓库根目录的 .deploy.env（不进 git），见 .deploy.env.example：
#   DEPLOY_HOST=user@host     DEPLOY_KEY=~/.ssh/xxx.key     DEPLOY_DIR=/www/wwwroot/<站点>
#   DEPLOY_OWNER=www:www（可选，网站文件的属主）
#   BACKUP_DIR=backups（可选，本地保存服务器备份的目录；设 SKIP_BACKUP=1 可跳过拉取）
#
# 做的事：构建 → 打包上传到服务器的临时目录 → 备份要换掉的那几项到 ~/backups/ → 换上新的 → 检查；
# 站点目录里构建产物以外的东西不动（页面用相对路径，放在子路径下也能用）。
# 后端装过的话（tools/setup-server.sh），热备 SQLite 数据库到 ~/backups/db-*.db.gz、上传 main.js 并重启 dnd-v2。
# 最后把服务器上 ~/backups/ 里本地还没有的备份文件（站点包 + 数据库）增量拉到本地 BACKUP_DIR/ 做双重保险。
# 页面本身是纯静态的（数据在 dist/5etools 里），站点外面那道 HTTP 基本认证不受影响。
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .deploy.env ] && set -a && . ./.deploy.env && set +a
: "${DEPLOY_HOST:?缺 DEPLOY_HOST（写在 .deploy.env 里）}"
: "${DEPLOY_DIR:?缺 DEPLOY_DIR（写在 .deploy.env 里）}"
DEPLOY_OWNER="${DEPLOY_OWNER:-www:www}"
SSH=(ssh -o BatchMode=yes)
[ -n "${DEPLOY_KEY:-}" ] && SSH+=(-i "${DEPLOY_KEY/#\~/$HOME}")

if [ "${SKIP_BUILD:-}" != 1 ]; then
  npm run typecheck
  npm test
  npm run build
  npm run build:server
fi
[ -f dist/index.html ] || { echo "dist/index.html 不存在：先构建" >&2; exit 1; }
[ -d dist/5etools ] || echo "⚠️ dist 里没有 5etools 数据：页面会直接去站点取（可能被跨域挡住）" >&2

STAMP=$(date +%Y%m%d-%H%M%S)
STAGE="/tmp/deploy-$STAMP"
echo "上传到 $DEPLOY_HOST:$STAGE …"
tar -C dist -czf - . | "${SSH[@]}" "$DEPLOY_HOST" "mkdir -p '$STAGE' && tar -xzf - -C '$STAGE'"

echo "备份并替换 $DEPLOY_DIR …"
"${SSH[@]}" "$DEPLOY_HOST" bash -s -- "$DEPLOY_DIR" "$STAGE" "$STAMP" "$DEPLOY_OWNER" <<'REMOTE'
set -euo pipefail
DIR="$1"; STAGE="$2"; STAMP="$3"; OWNER="$4"
sudo mkdir -p "$DIR"
cd "$STAGE"
# 只换构建产物里有的那几项（index.html、assets、5etools…）：站点根目录里的别的东西
# （宝塔的 .user.ini、证书验证用的 .well-known、错误页）不动
ITEMS=(); for f in * .[!.]*; do [ -e "$f" ] && ITEMS+=("$f"); done
OLD=(); for f in "${ITEMS[@]}"; do sudo test -e "$DIR/$f" && OLD+=("$f"); done
mkdir -p ~/backups
if [ ${#OLD[@]} -gt 0 ]; then
  sudo tar -czf ~/backups/"site-$STAMP.tar.gz" -C "$DIR" "${OLD[@]}"
  echo "  旧版本备份：~/backups/site-$STAMP.tar.gz"
fi
sudo chown -R "$OWNER" "$STAGE"
# index.html 最后换：它引用的新 assets 先到位
for f in "${ITEMS[@]}"; do
  [ "$f" = index.html ] && continue
  sudo rm -rf "$DIR/$f.old"
  if sudo test -e "$DIR/$f"; then sudo mv "$DIR/$f" "$DIR/$f.old"; fi
  sudo mv "$STAGE/$f" "$DIR/$f"
  sudo rm -rf "$DIR/$f.old"
done
sudo mv -f "$STAGE/index.html" "$DIR/index.html"
cd / && sudo rmdir "$STAGE"
echo "  已替换：${#ITEMS[@]} 项（$(sudo du -sh "$DIR" | cut -f1)）"
REMOTE

# 后端（打包后的 dist-server/main.js）：服务装过了（tools/setup-server.sh）才更新
if "${SSH[@]}" "$DEPLOY_HOST" 'systemctl cat dnd-v2 >/dev/null 2>&1'; then
  # 部署前先把线上 SQLite 热备成单文件（含 WAL 最新提交），与站点备份一起放进 ~/backups/
  if [ "${SKIP_BACKUP:-}" != 1 ]; then
    echo "备份线上数据库 …"
    "${SSH[@]}" "$DEPLOY_HOST" bash -s -- "$STAMP" <<'DB_BACKUP'
set -euo pipefail
STAMP="$1"
DB="/var/lib/dnd-v2/server.db"
sudo test -f "$DB" || exit 0
mkdir -p ~/backups
chmod 700 ~/backups
TMP="/tmp/dnd-db-$STAMP.db"
sudo rm -f "$TMP"
sudo -u www node --disable-warning=ExperimentalWarning --input-type=module -e \
  "import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync(process.argv[1]); db.exec('PRAGMA busy_timeout=5000;'); db.exec(\"VACUUM INTO '\" + process.argv[2].replace(/'/g, \"''\") + \"'\");" \
  "$DB" "$TMP"
sudo gzip -c "$TMP" > ~/backups/"db-$STAMP.db.gz"
chmod 600 ~/backups/"db-$STAMP.db.gz"
sudo rm -f "$TMP"
echo "  数据库备份：~/backups/db-$STAMP.db.gz（$(du -h ~/backups/"db-$STAMP.db.gz" | cut -f1)）"
DB_BACKUP
  fi
  echo "更新后端 …"
  [ -f dist-server/main.js ] || { echo "dist-server/main.js 不存在：先 npm run build:server" >&2; exit 1; }
  # 小机器上 node 加载打包文件要十几秒：健康检查最多等 30 秒
  "${SSH[@]}" "$DEPLOY_HOST" "sudo tee /opt/dnd-v2/main.js >/dev/null && sudo systemctl restart dnd-v2 && for i in \$(seq 30); do sleep 1; curl -sf http://127.0.0.1:${API_PORT:-8789}/api/health >/dev/null && { echo \"  后端已重启（\${i} 秒）\"; exit 0; }; done; echo '  后端 30 秒内没起来：sudo journalctl -u dnd-v2 -n 30' >&2; exit 1" < dist-server/main.js
else
  echo "（服务器上还没装后端：先跑一次 bash tools/setup-server.sh）"
fi

if [ "${SKIP_BACKUP:-}" != 1 ]; then
  BACKUP_DIR="${BACKUP_DIR:-backups}"
  mkdir -p "$BACKUP_DIR"
  echo "同步服务器备份到本地 $BACKUP_DIR/ …"
  MISSING=$(
    "${SSH[@]}" "$DEPLOY_HOST" 'cd ~/backups 2>/dev/null && ls -1A' | tr -d '\r' | while IFS= read -r name; do
      [ -n "$name" ] && [ ! -e "$BACKUP_DIR/$name" ] && printf '%s\n' "$name"
    done
  )
  if [ -n "$MISSING" ]; then
    COUNT=$(printf '%s\n' "$MISSING" | wc -l | tr -d ' ')
    printf '%s\n' "$MISSING" | "${SSH[@]}" "$DEPLOY_HOST" 'tar -C ~/backups -cf - -T -' | tar -C "$BACKUP_DIR" -xf -
    echo "  已拉取 $COUNT 个新备份到 $BACKUP_DIR/"
  else
    echo "  本地备份已是最新（共 $(ls -1A "$BACKUP_DIR" | wc -l | tr -d ' ') 个文件）"
  fi
fi

echo "完成。打开站点后强制刷新一次（Ctrl+F5）。"
