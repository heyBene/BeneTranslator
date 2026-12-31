import hashlib

from common import login, authorized, sign, verify


def test_session_cookie(monkeypatch):
    monkeypatch.setenv('ACCESS_HASH', hashlib.sha256(b'pass').hexdigest())
    assert not login('wrong')
    cookie = login('pass')
    assert 'HttpOnly' in cookie and 'SameSite=Strict' in cookie
    assert authorized({'cookie': cookie.split(';')[0]})
    assert not authorized({'cookie': cookie.split(';')[0] + 'a'})
    assert not authorized({})


def test_ticket():
    assert verify(sign('one', 20, 'secret'), 'secret') == 'one'
    assert not verify(sign('one', -1, 'secret'), 'secret')
    assert not verify(sign('one', 20, 'secret'), 'wrong')
    assert not verify('invalid', 'key')
    assert not verify('a.99999999999.中文', 'key')
