# Vendored front-end libraries

Served with the desktop, so it needs no CDN and no build. Restored unchanged from Substrate's own history (commit
`97f63b5`, `workbench/web/vendor/`; the workbench was removed in S-228). The test `scripts/tests/test_desktop.py`
checks every file against the hashes below.

| File | Package | Licence | sha256 |
| --- | --- | --- | --- |
| `dockview-core-8.6.2.esm.min.js` | dockview-core@8.6.2 (ESM) | MIT, `dockview-LICENSE.md` | `6d341b754f2e218e0ae626917b901ab28d685fe48d50ad2a64c8ea56eaca4e4c` |
| `dockview-8.6.2.css` | dockview-core@8.6.2 (stylesheet extracted from its UMD build) | MIT, `dockview-LICENSE.md` | `a7f21fe09234eba4da2bfde1bb8cd3451b39500a2f24ecb95ae1f676a92234be` |
| `alpine-csp-3.17.5.esm.min.js` | alpinejs CSP build 3.17.5 (ESM) | MIT, `alpine-LICENSE.md` | `db008a8263a316031d4ab7d259f8d5656a9b9ade33a810fa802edf62e0b09670` |

Alpine's CSP build parses expressions itself (no `eval`), so the page's Content-Security-Policy needs no
`'unsafe-eval'`. Its expressions are limited to property reads and method calls: logic lives in `app.js`.
