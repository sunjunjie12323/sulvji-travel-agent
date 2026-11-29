"""Access policy for the development account/sync route.

The service has no TLS and no gateway, so it stays loopback-only unless the
operator explicitly opts into a trusted LAN via GUKESONG_SYNC_ALLOW_LAN.
"""
import ipaddress
from urllib.parse import urlsplit

LOOPBACK = ('localhost', '127.0.0.1', '::1')
LAN_NETWORKS = tuple(ipaddress.ip_network(cidr) for cidr in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16'))
LOOPBACK_ONLY = '同步服务仅供本机联调，部署前需配置HTTPS和网关'
BAD_HOST = '无效的服务主机'
CROSS_SITE = '不允许跨站同步请求'


def _hostname(host_header):
    try:
        return urlsplit('http://' + (host_header or '')).hostname
    except ValueError:
        return None


def sync_allowed(client_ip, host_header, origin, allow_lan=False):
    """Return ``(allowed, error)``; `error` is the 403 message, empty when allowed."""
    host = host_header or ''
    try:
        ip = ipaddress.ip_address(client_ip)
    except ValueError:
        return False, LOOPBACK_ONLY
    hostname = _hostname(host)
    if ip.is_loopback:
        ok = hostname in LOOPBACK
    elif allow_lan and any(ip in network for network in LAN_NETWORKS):
        # LAN clients may only address this very machine.
        ok = hostname is not None and hostname in (str(ip), 'localhost')
    else:
        return False, LOOPBACK_ONLY
    if not ok:
        return False, BAD_HOST
    if origin not in (None, 'http://' + host, 'https://' + host):
        return False, CROSS_SITE
    return True, ''