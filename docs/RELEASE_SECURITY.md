# ACE Studio release security and signing-key rotation

Early ACE Studio archives contained a release-signing private seed. That trust chain must be treated as compromised. The enhanced release system fails closed until a new public key is independently pinned.

## 1. Generate a fresh key on the maintainer machine

```bash
python package.py keygen --pin --label "post-rotation release key"
```

The private Ed25519 seed is written under `~/.ace_studio_release_keys/` and must never be copied into the repository, a ZIP, CI artifact, support bundle, or shared backup. Only the **public** record in `trusted_release_keys.json` belongs in source control.

## 2. Revoke an old key

```bash
python package.py revoke <key-id>
```

Clients reject revoked keys and releases below a key's `not_before_sequence` floor. Release metadata carries `key_id`, semantic version, monotonically increasing `sequence`, timestamp, and the signed manifest digest.

## 3. Build clean source packages

```bash
python package.py source --out ACE-Studio-Enhanced-Source.zip
python package.py scan .
```

The source builder uses a positive clean-copy policy and rejects databases, WAL/SHM files, sessions, logs, `.env`, bearer-token files, private keys, nested private-key archives, dependency caches, and research runtime state.

## 4. Build signed frozen releases

First ensure the frontend production build and backend tests pass, then:

```bash
python package.py build --version X.Y.Z --key-id <fresh-key-id> --sequence <monotonic-number>
python package.py verify ACE-Studio-pyi-<platform>.zip
```

Signing refuses a key that is not independently present as active in `trusted_release_keys.json`.

## 5. Updater guarantees

The updater verifies the independently pinned key ID, signature, manifest digest, every signed file hash, release sequence and version. It rejects downgrade/replay attempts, unsafe ZIP paths, forbidden runtime/private-state files, untrusted or revoked keys, and incomplete manifests. Before swapping an installation it creates a rollback snapshot; Settings exposes rollback status/recovery.

Never restore the private seed from the compromised archive merely to preserve compatibility. Rotate trust deliberately instead.
