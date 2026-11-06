# Infrastructure Security

**Applies to:** Load balancers (HAProxy, AWS ALB, GCP LB, Nginx), reverse proxies (Nginx, Caddy, Traefik), CDNs, DNS  
**Layer:** DMZ / Network Edge  

---

## Key Principle

> The network edge is where public traffic first enters your system.  
> Every unnecessary port, protocol, header, and service must be turned off here.  
> Assume anything reaching the edge is hostile until proven otherwise.

---

## Threats & Mitigations

### I-1 · DDoS / Volumetric Flood
| Field | Detail |
|-------|--------|
| **STRIDE** | Denial of Service |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | 🔲 Open (host) |
| **Evidence** | Put a CDN/WAF with DDoS protection in front. In the app: request size cap, rate limits on sign-in and webhooks. |
| **Threat** | A flood of requests or connections takes the entire site offline. |
| **Mitigation** | Rate limiting and connection throttling at the load balancer (e.g. HAProxy `stick-tables`, `maxconn`). CDN with DDoS protection (Cloudflare, AWS Shield). Auto-scaling for burst traffic. Block obvious attack patterns at the edge. |

---

### I-2 · Weak or Outdated TLS
| Field | Detail |
|-------|--------|
| **STRIDE** | Information Disclosure |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | 🔲 Open (host) |
| **Evidence** | TLS is terminated by the host or reverse proxy. Require TLS 1.2+ and confirm with SSL Labs after deploy. |
| **Threat** | Old TLS versions (TLS 1.0 / 1.1) or weak cipher suites allow traffic to be decrypted by an attacker on the network. |
| **Mitigation** | TLS 1.2 minimum, TLS 1.3 preferred. Disable SSLv3, TLS 1.0, TLS 1.1. Use only strong cipher suites. Enable **HSTS** with a long `max-age`. Test config regularly with [SSL Labs](https://www.ssllabs.com/ssltest/). |

---

### I-3 · SSL / TLS Private Key Compromise
| Field | Detail |
|-------|--------|
| **STRIDE** | Spoofing |
| **Severity** | Critical |
| **Ticket** | — (no tracker configured) |
| **Status** | 🔲 Open (host) |
| **Evidence** | Certificates and private keys are the host's. None are in the repository. |
| **Threat** | A stolen private key lets an attacker impersonate your site or decrypt past traffic (if forward secrecy is not in use). |
| **Mitigation** | Store private keys in a secrets manager or HSM. File permissions 600, root-only read. Use ECDHE cipher suites for forward secrecy. Revoke and rotate immediately on suspected compromise. |

---

### I-4 · Missing Security Headers
| Field | Detail |
|-------|--------|
| **STRIDE** | Tampering / Info Disclosure |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | Every response: `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, COOP. The page also gets a strict CSP. `Strict-Transport-Security` is one year with subdomains in production (raised from 180 days). All tested. |
| **Threat** | Without security headers, browsers allow XSS, clickjacking, MIME sniffing, and referrer leakage. |
| **Mitigation** | Set the following headers on **all** responses: `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Strict-Transport-Security`, `Referrer-Policy: no-referrer`, `Permissions-Policy`. Test with [securityheaders.com](https://securityheaders.com/). |

---

### I-5 · Server / Version Disclosure
| Field | Detail |
|-------|--------|
| **STRIDE** | Information Disclosure |
| **Severity** | Low |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | `X-Powered-By` removed (found sending "Express"; fixed and tested). |
| **Threat** | Error pages and `Server:` headers reveal the software version, which helps attackers find known CVEs. |
| **Mitigation** | `server_tokens off` (Nginx) / suppress version in HAProxy / custom error pages. Return a generic `Server: webserver` header or none at all. |

---

### I-6 · Directory Listing Enabled
| Field | Detail |
|-------|--------|
| **STRIDE** | Information Disclosure |
| **Severity** | Low |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | No directory listing; only the built `dist/` is served. |
| **Threat** | Web server exposes a browsable directory listing, leaking internal file names and structure. |
| **Mitigation** | `autoindex off` in Nginx. Ensure no S3 bucket or object storage has public listing enabled. |

---

### I-7 · Hidden / Dotfiles Exposed
| Field | Detail |
|-------|--------|
| **STRIDE** | Information Disclosure |
| **Severity** | Critical |
| **Ticket** | — (no tracker configured) |
| **Status** | ✅ Mitigated |
| **Evidence** | Dotfiles, `package.json`, source and traversal attempts never return file contents (tested). FOUND AND FIXED: the build wrote the backend bundle and its full source map into the public `dist/` folder. They now go to `server-build/`, and the static server also refuses `*.map` and `server.cjs*`. |
| **Threat** | `.env`, `.git`, `config.yml`, `id_rsa`, and similar files are downloadable directly from the web root. |
| **Mitigation** | `location ~ /\. { deny all; }` in Nginx. Block dotfiles and config file extensions at the web server level. Ensure no source directories are inside the served public folder. |

---

### I-8 · Backend Port Directly Accessible
| Field | Detail |
|-------|--------|
| **STRIDE** | Spoofing / Elevation of Privilege |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | 🔲 Open (host) |
| **Evidence** | New `HOST` setting binds the app to a private address (for example `127.0.0.1` behind a proxy). Firewalling the app port is the host's job. |
| **Threat** | Attackers bypass the reverse proxy by hitting the app server's internal port directly (e.g. port 3000 / 8000 / 8080), skipping rate limiting, WAF, and security headers. |
| **Mitigation** | Bind app server to `127.0.0.1` or a private internal IP only. Firewall rules block all external access to app server ports. Only the reverse proxy / load balancer IP is allowed. |

---

### I-9 · Reverse Proxy Running as Root
| Field | Detail |
|-------|--------|
| **STRIDE** | Elevation of Privilege |
| **Severity** | High |
| **Ticket** | — (no tracker configured) |
| **Status** | 🔲 Open (host) |
| **Evidence** | No container or proxy configuration in the repository. Run the process as a non-root user. |
| **Threat** | If the reverse proxy is compromised, running as root gives the attacker full server control. |
| **Mitigation** | Run Nginx/Caddy worker processes as a non-root user (e.g. `www-data`). Use Linux capabilities (`CAP_NET_BIND_SERVICE`) instead of root for port 80/443 binding. |

---

### I-10 · Header / Request Smuggling
| Field | Detail |
|-------|--------|
| **STRIDE** | Tampering |
| **Severity** | Medium |
| **Ticket** | — (no tracker configured) |
| **Status** | 🔲 Open (host) |
| **Evidence** | Handled by the proxy/edge. `body-parser` raised to 1.20.9 (denial-of-service advisory). Keep Node and the proxy patched. |
| **Threat** | Inconsistencies in how the proxy and backend parse HTTP headers allow an attacker to inject requests or poison shared connections. |
| **Mitigation** | Keep proxy and backend HTTP parsing consistent. Reject ambiguous `Transfer-Encoding` / `Content-Length` combinations. Keep reverse proxy and app server versions current. Test with [https://portswigger.net/web-security/request-smuggling](https://portswigger.net/web-security/request-smuggling) tooling. |

---

## Checklist

- [ ] TLS 1.2+ only; SSLv3 / TLS 1.0 / TLS 1.1 disabled — confirmed with SSL Labs — _host: confirm TLS 1.2+ with SSL Labs after deploy_
- [x] HSTS enabled with long `max-age` — _one year with subdomains_
- [ ] Private key stored in secrets manager; file permissions 600 — _host-managed_
- [x] All security headers present on every response (verified with securityheaders.com) — _tested on every response_
- [x] `server_tokens off` / version suppression in place — _`X-Powered-By` removed_
- [x] `autoindex off`; no public bucket listing — _only the built web app is served_
- [x] Dotfiles and config extensions blocked (`location ~ /\. { deny all; }`) — _dotfiles and source never returned (tested)_
- [ ] App server bound to internal IP only; external ports firewalled — _host: set `HOST=127.0.0.1` behind the proxy and firewall the app port_
- [ ] Reverse proxy running as non-root user — _host: run as a non-root user_
- [ ] Rate limiting and connection throttling configured at load balancer — _host: add a WAF / load-balancer limit_
- [ ] DDoS protection layer in place (CDN or cloud provider shield) — _host: enable a CDN shield_

---

## Tools

| Purpose | Tool |
|---------|------|
| TLS config testing | [SSL Labs](https://www.ssllabs.com/ssltest/) |
| Header testing | [securityheaders.com](https://securityheaders.com/) |
| WAF | [ModSecurity](https://modsecurity.org/) / Cloudflare WAF / AWS WAF |
| DDoS protection | [Cloudflare](https://www.cloudflare.com/) / AWS Shield / GCP Cloud Armor |
| Certificate management | [Let's Encrypt](https://letsencrypt.org/) + auto-renewal |
