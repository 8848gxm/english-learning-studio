#!/bin/bash
PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$PROJECT_DIR" || exit 1
if ! command -v python3 >/dev/null 2>&1; then
  echo '未找到 Python 3，无法启动工作台。'
  read -r -p '按回车关闭窗口…' _
  exit 1
fi
if python3 scripts/local-preview.py; then
  if ! open -a 'Microsoft Edge' 'http://127.0.0.1:5173/'; then
    echo '无法自动打开 Edge，请手动打开 http://127.0.0.1:5173/'
    read -r -p '按回车关闭窗口…' _
    exit 1
  fi
else
  echo '启动失败，请查看上方提示。'
  read -r -p '按回车关闭窗口…' _
  exit 1
fi
