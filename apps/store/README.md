# Griffin extension store

The store from [docs/plugins.md](../../docs/plugins.md): installs submit extensions they wrote, the
store admin approves or rejects every version, and installs see and install what each version's
visibility allows (private, link, org, public). A submission is fetched at its commit, read as an
install reads it and scanned for credentials; nothing in it runs here.

```bash
docker build -f apps/store/Dockerfile -t griffin-store .
docker run -d -p 3400:3400 -v griffin-store:/data griffin-store
```

- `STORE_DATA` (`/data`): `store.sqlite` and `admin.token` (made once, mode 0600; read it on the host).
- `STORE_ADMIN_TOKEN`: the admin token instead of the file.
- `STORE_REGISTRATION=admin`: only the admin may create install keys (default: open).

API (Bearer: an install key or the admin token; none = the public listing):

| | |
|---|---|
| `POST /api/installs {name}` | an install signs up; its key is shown once |
| `GET /api/catalog?q=` | approved extensions: public, plus org for member installs |
| `GET /api/extensions/:id`, `GET /api/link/:token` | one extension, if the caller may see it |
| `POST /api/extensions/:id/install` | the latest approved commit to install (counts an install) |
| `POST /api/submissions {url, sha, subdir, visibility}` | a new version, checked and queued |
| `GET /api/mine` | the caller's extensions and every version's status |
| `GET /api/admin/queue`, `POST /api/admin/versions/:id {decision, reason}` | review |
| `GET /api/admin/installs`, `POST /api/admin/installs/:id {member}` | who is in the org |
