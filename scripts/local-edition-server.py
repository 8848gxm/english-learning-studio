#!/usr/bin/env python3
"""Serve the packaged local edition on its stable origin without changing user data."""
import argparse
import functools
import http.server
import socket
import sys
from pathlib import Path

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=5173)
    args = parser.parse_args()
    root = Path(__file__).resolve().parent / 'dist'
    if not (root / 'index.html').is_file():
        print('找不到 dist/index.html，请完整解压发布包。', file=sys.stderr)
        return 1
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(root))
    try:
        server = http.server.ThreadingHTTPServer(('127.0.0.1', args.port), handler)
    except OSError as error:
        print(f'无法启动：127.0.0.1:{args.port} 已被占用或不可用（{error}）。请检查已有服务，不会自动关闭其他程序。', file=sys.stderr)
        return 1
    print(f'工作台已启动：http://127.0.0.1:{args.port}/', flush=True)
    print('请在固定使用的浏览器打开上述地址。关闭此窗口可停止服务。', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0

if __name__ == '__main__':
    sys.exit(main())
