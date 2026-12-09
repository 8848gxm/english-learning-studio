#!/usr/bin/env python3
"""Start only this project's existing static preview; never stop other services."""
import argparse
import ipaddress
import json
import re
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / 'dist'
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def current_index(url):
    try:
        with OPENER.open(url, timeout=1) as response:
            html = response.read(2 * 1024 * 1024)
            if response.status != 200 or html != (DIST / 'index.html').read_bytes():
                return False
        assets = re.findall(rb'(?:src|href)="(/assets/[A-Za-z0-9._-]+)"', html)
        if not assets:
            return False
        for asset in assets:
            path = asset.decode('ascii')
            with OPENER.open(url.rstrip('/') + path, timeout=1) as response:
                if response.status != 200 or response.read(4 * 1024 * 1024) != (DIST / path.lstrip('/')).read_bytes():
                    return False
        return True
    except (OSError, urllib.error.URLError, UnicodeError):
        return False


def private_address():
    if sys.platform != 'darwin':
        return None
    for interface in ('en0', 'en1'):
        result = subprocess.run(['ipconfig', 'getifaddr', interface], capture_output=True, text=True, check=False)
        try:
            address = ipaddress.ip_address(result.stdout.strip())
            if address.version == 4 and address.is_private and not address.is_loopback and not address.is_link_local:
                return str(address)
        except ValueError:
            continue
    return None


def start(address, port):
    url = f'http://{address}:{port}/'
    if current_index(url):
        return {'url': url, 'status': 'already_running'}
    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        probe.bind((address, port))
    except OSError:
        return {'url': url, 'status': 'port_in_use'}
    finally:
        probe.close()
    process = subprocess.Popen([sys.executable, '-m', 'http.server', str(port), '--bind', address, '--directory', str(DIST)],
                               stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               start_new_session=True, close_fds=True)
    for _ in range(30):
        if current_index(url):
            return {'url': url, 'status': 'started', 'pid': process.pid}
        if process.poll() is not None:
            break
        time.sleep(0.1)
    return {'url': url, 'status': 'start_failed'}


def port(value):
    value = int(value)
    if value < 1024 or value > 65535:
        raise argparse.ArgumentTypeError('port must be between 1024 and 65535')
    return value


def main():
    parser = argparse.ArgumentParser(description='Start the existing English Learning Studio local preview.')
    parser.add_argument('--lan', action='store_true', help='also serve on this Mac private network address')
    parser.add_argument('--port', type=port, default=5173)
    parser.add_argument('--lan-port', type=port, default=5174)
    parser.add_argument('--json', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    if not (DIST / 'index.html').is_file():
        parser.error('dist/index.html is missing; build or restore the static files first')
    results = [start('127.0.0.1', args.port)]
    if args.lan:
        address = private_address()
        results.append(start(address, args.lan_port) if address else {'url': None, 'status': 'no_private_address'})
    if args.json:
        print(json.dumps(results))
    else:
        descriptions = {'started': '已启动', 'already_running': '已在运行', 'port_in_use': '端口已被其他服务占用', 'start_failed': '启动失败', 'no_private_address': '未找到私网 IPv4 地址'}
        for result in results:
            print(f"{descriptions[result['status']]}：{result['url'] or '局域网预览'}")
        if args.lan:
            print('局域网 HTTP 仅用于本地预览，云账号需要 HTTPS；设备之间的数据不会自动同步。')
    return 0 if all(result['status'] in ('started', 'already_running') for result in results) else 1


if __name__ == '__main__':
    sys.exit(main())
