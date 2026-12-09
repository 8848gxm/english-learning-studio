#!/usr/bin/env python3
"""Exercise the preview launcher using isolated ports, without touching existing servers."""
import json
import os
import signal
import socket
import subprocess
import sys
import unittest
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'scripts' / 'local-preview.py'


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def launch(*arguments):
    process = subprocess.run([sys.executable, str(SCRIPT), '--json', *arguments], capture_output=True, text=True, timeout=15)
    return process, json.loads(process.stdout)


class PreviewLauncherTest(unittest.TestCase):
    def test_start_and_reuse_without_restarting(self):
        selected = str(free_port())
        process, result = launch('--port', selected)
        self.assertEqual(process.returncode, 0, process.stderr)
        self.assertEqual(result[0]['status'], 'started')
        pid = result[0]['pid']
        try:
            second, again = launch('--port', selected)
            self.assertEqual(second.returncode, 0, second.stderr)
            self.assertEqual(again[0]['status'], 'already_running')
            os.kill(pid, 0)
        finally:
            os.kill(pid, signal.SIGTERM)

    def test_occupied_port_is_not_touched(self):
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            listener.listen(2)
            selected = str(listener.getsockname()[1])
            process, result = launch('--port', selected)
            self.assertEqual(process.returncode, 1)
            self.assertEqual(result[0]['status'], 'port_in_use')
            self.assertNotEqual(listener.fileno(), -1)

    def test_matching_index_with_missing_assets_is_not_accepted(self):
        class IncompleteSite(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path == '/':
                    payload = (ROOT / 'dist' / 'index.html').read_bytes()
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(payload)
                else:
                    self.send_error(404)
            def log_message(self, *_):
                pass
        server = HTTPServer(('127.0.0.1', 0), IncompleteSite)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            process, result = launch('--port', str(server.server_port))
            self.assertEqual(process.returncode, 1)
            self.assertEqual(result[0]['status'], 'port_in_use')
            self.assertTrue(thread.is_alive())
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_private_preview_starts_only_when_requested(self):
        local_port, lan_port = str(free_port()), str(free_port())
        while local_port == lan_port:
            lan_port = str(free_port())
        process, result = launch('--port', local_port, '--lan-port', lan_port, '--lan')
        started = [entry['pid'] for entry in result if entry['status'] == 'started']
        try:
            if result[-1]['status'] == 'no_private_address':
                self.skipTest('No eligible local private address')
            self.assertEqual(process.returncode, 0, process.stderr)
            self.assertEqual([entry['status'] for entry in result], ['started', 'started'])
            self.assertTrue(result[1]['url'].startswith(('http://192.168.', 'http://10.', 'http://172.')))
        finally:
            for pid in started:
                os.kill(pid, signal.SIGTERM)


if __name__ == '__main__':
    unittest.main()
