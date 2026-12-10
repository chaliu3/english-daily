import functools
import http.server
import socket
import socketserver
import sys
from pathlib import Path

DOCS_DIR = Path(__file__).resolve().parent.parent / "docs"


def get_lan_ip() -> str:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(DOCS_DIR))

    for candidate in range(port, port + 10):
        try:
            socketserver.TCPServer.allow_reuse_address = True
            with socketserver.TCPServer(("0.0.0.0", candidate), handler) as httpd:
                lan_ip = get_lan_ip()
                print("=" * 56)
                print("30 天出行英语训练系统 - 局域网手机预览服务器已启动")
                print(f"电脑本地访问: http://127.0.0.1:{candidate}/")
                print(f"手机浏览器/微信访问 (同一 Wi-Fi): http://{lan_ip}:{candidate}/")
                print("按 Ctrl+C 停止预览服务")
                print("=" * 56)
                httpd.serve_forever()
        except OSError:
            continue


if __name__ == "__main__":
    main()
