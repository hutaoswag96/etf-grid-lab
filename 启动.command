#!/bin/zsh
# 双击本文件即可启动 ETF Grid Lab（关掉终端窗口即停止服务）
cd "$(dirname "$0")"
if [ ! -d dist ]; then
  echo "首次运行，正在构建…"
  npm install && npm run build
fi
echo "启动中：http://127.0.0.1:4173/"
open "http://127.0.0.1:4173/"
npx vite preview --port 4173 --host 127.0.0.1
