"""Browser assets, session cookies and stream tickets."""
import hashlib
import hmac
import os
import time
from http.cookies import SimpleCookie
from pathlib import Path

ORIGIN = os.environ.get('ORIGIN', 'http://localhost:8765')
WEB = Path(__file__).parent / 'web'
MIME = {'/': 'text/html; charset=utf-8', '/app.js': 'text/javascript',
        '/timeline.js': 'text/javascript', '/mic.js': 'text/javascript', '/style.css': 'text/css', '/license.txt': 'text/plain'}
HEADERS = {
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Permissions-Policy': 'microphone=(self), camera=()',
    'Content-Security-Policy': "default-src 'self'; connect-src 'self' " + ORIGIN.replace('http', 'ws', 1)
                               + "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
}


def asset(path):
    return (WEB / ('index.html' if path == '/' else path[1:])).read_text()


def sign(subject, duration, key):
    body = f'{subject}.{int(time.time()) + duration}'
    mac = hmac.digest(key.encode(), body.encode(), 'sha256').hex()
    return f'{body}.{mac}'


def verify(token, key):
    if not isinstance(token, str) or not token.isascii() or len(token) > 150:
        return None
    try:
        body, mac = token.rsplit('.', 1)
        subject, expires = body.split('.')
        if int(expires) > time.time() and hmac.compare_digest(
                mac, hmac.digest(key.encode(), body.encode(), 'sha256').hex()):
            return subject
    except ValueError:
        pass
    return None


def login(password):
    key = os.environ['ACCESS_HASH']
    if isinstance(password, str) and hmac.compare_digest(hashlib.sha256(password.encode()).hexdigest(), key):
        ttl = 90 * 86400
        cookie = f'bt={sign("host", ttl, key)}; Max-Age={ttl}; HttpOnly; SameSite=Strict; Path=/'
        return cookie + ('; Secure' if ORIGIN.startswith('https:') else '')


def authorized(headers):
    cookies = SimpleCookie(headers.get('cookie', ''))
    return 'bt' in cookies and verify(cookies['bt'].value, os.environ['ACCESS_HASH']) == 'host'
