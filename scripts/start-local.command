#!/bin/bash
cd "$(dirname "$0")" || exit 1
if ! command -v python3 >/dev/null 2>&1; then
  echo '未找到 Python 3。请先安装 Python 3 后重新打开。'
  read -r -p '按回车关闭窗口…' _
  exit 1
fi
python3 ./local-edition-server.py
status=$?
if [ "$status" -ne 0 ]; then read -r -p '按回车关闭窗口…' _; fi
exit "$status"
