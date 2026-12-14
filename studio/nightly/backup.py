"""Create an age-encrypted PostgreSQL dump or verify it on local disposable PostgreSQL."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from uuid import uuid4


class BackupError(RuntimeError):
    pass


def execute(command, *, env=None, output=subprocess.DEVNULL, stdin=None, timeout=600):
    try:
        result = subprocess.run(command, env=env, stdin=stdin, stdout=output, stderr=subprocess.DEVNULL,
                                check=True, timeout=timeout)
        return result.stdout
    except (OSError, subprocess.SubprocessError):
        raise BackupError(f"{command[0]} failed") from None


def create(artifact: Path, recipient: str, schemas: list[str], database_env: dict[str, str],
           *, database_url: str | None = None):
    if artifact.suffix != ".age" or not schemas:
        raise ValueError("use an .age output and select the approved schemas")
    if artifact.exists():
        raise BackupError("artifact already exists")
    with tempfile.TemporaryDirectory(dir=artifact.parent, prefix=".backup-") as temporary:
        with (Path(temporary) / "encrypted").open("xb") as encrypted:
            os.fchmod(encrypted.fileno(), 0o600)
            dump_command = ["pg_dump", "--format=custom", "--no-password", "--strict-names"]
            dump_command.extend(f"--schema={name}" for name in schemas)
            if database_url is not None:
                dump_command.append(f"--dbname={database_url}")
            env = {**without_pg(), **database_env, "PGCONNECT_TIMEOUT": "10"}
            try:
                with subprocess.Popen(dump_command, env=env, stdout=subprocess.PIPE,
                                      stderr=subprocess.DEVNULL) as dump:
                    try:
                        execute(["age", "--encrypt", "--recipient", recipient],
                                output=encrypted, stdin=dump.stdout)
                    finally:
                        dump.stdout.close()
                        if dump.poll() is None:
                            try:
                                dump.wait(timeout=5)
                            except subprocess.TimeoutExpired:
                                dump.kill()
                                dump.wait()
                    if dump.returncode or not encrypted.tell():
                        raise BackupError("pg_dump failed or emitted no artifact")
                os.fsync(encrypted.fileno())
                os.link(encrypted.name, artifact)
                fd = os.open(artifact.parent, os.O_RDONLY)
                try:
                    os.fsync(fd)
                finally:
                    os.close(fd)
            except OSError:
                raise BackupError("could not write encrypted backup") from None
    return artifact.stat().st_size


def without_pg():
    return {key: value for key, value in os.environ.items() if not key.startswith("PG")}


def decrypt(artifact, identity, archive):
    try:
        with identity.open("rb") as key:
            if not key.read(1):
                raise OSError
    except OSError:
        raise BackupError("recovery encryption key unavailable") from None
    try:
        execute(["age", "--decrypt", "--identity", str(identity.resolve()), str(artifact.resolve())],
                output=archive)
    except BackupError:
        raise BackupError("backup decryption failed with the supplied recovery encryption key") from None


def verify_files(result, root):
    try:
        references = json.loads(result)
        if not isinstance(references, list):
            raise ValueError
        root = root.resolve(strict=True)
        if not root.is_dir():
            raise ValueError
    except (OSError, ValueError):
        raise BackupError("referenced files check failed: expected a file list and a readable copy directory") from None
    for index, reference in enumerate(references, start=1):
        try:
            if not isinstance(reference, str) or not reference:
                raise ValueError
            relative = Path(reference)
            if relative.is_absolute() or ".." in relative.parts:
                raise ValueError
            path = (root / relative).resolve(strict=True)
            if not path.is_relative_to(root) or not path.is_file():
                raise ValueError
            with path.open("rb") as file:
                file.read(1)
        except (OSError, ValueError, RuntimeError):
            raise BackupError(f"referenced file unavailable (entry {index})") from None


def verify(artifact: Path, identity: Path, port: int, user: str, *,
           counts: Path, constraints: Path, permissions: Path, references: Path, files_root: Path,
           template: str = "template0", schema_dump: Path | None = None):
    if not 1 <= port <= 65535:
        raise ValueError("invalid local PostgreSQL port")
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,62}", template):
        raise ValueError("invalid local PostgreSQL template")
    env = without_pg()
    env.update(PGHOST="127.0.0.1", PGPORT=str(port), PGUSER=user, PGCONNECT_TIMEOUT="5",
               PGDATABASE="postgres")
    if "PGPASSFILE" in os.environ:
        env["PGPASSFILE"] = os.environ["PGPASSFILE"]
    db = f"nightly_restore_{uuid4().hex}"
    psql = ["psql", "-XqAtw", "-v", "ON_ERROR_STOP=1"]
    # Authenticate the entire ciphertext before giving pg_restore any bytes.
    with tempfile.TemporaryFile(dir=artifact.parent) as archive:
        decrypt(artifact, identity, archive)
        archive.seek(0)
        isolated = execute([*psql, "-c", """
            SELECT current_setting('max_worker_processes') = '0'
               AND current_setting('shared_preload_libraries') = ''
        """], env=env, output=subprocess.PIPE, timeout=30)
        if isolated.strip() != b"t":
            raise BackupError("rehearsal schedulers must be disabled on the local PostgreSQL server")
        execute([*psql, "-c", f'CREATE DATABASE "{db}" TEMPLATE "{template}" ALLOW_CONNECTIONS false'],
                env=env, timeout=30)
        try:
            execute([*psql, "-c", f'REVOKE CONNECT ON DATABASE "{db}" FROM PUBLIC; '
                     f'ALTER DATABASE "{db}" ALLOW_CONNECTIONS true'], env=env, timeout=30)
            restore_env = {**env, "PGDATABASE": db}
            restore = ["pg_restore", "--no-password", "--dbname", db, "--single-transaction"]
            if schema_dump:
                execute([*restore, "--section=pre-data", str(schema_dump.resolve())], env=restore_env)
                execute([*restore, "--data-only"], env=restore_env, stdin=archive)
                execute([*restore, "--section=post-data", str(schema_dump.resolve())], env=restore_env)
            else:
                # A schema-scoped dump of public recreates the schema present in template0.
                if template == "template0":
                    restore.extend(["--clean", "--if-exists"])
                execute(restore, env=restore_env, stdin=archive)

            def check(label, path):
                try:
                    return execute([*psql, "--single-transaction", "-f", str(path.resolve())],
                                   env={**restore_env, "PGOPTIONS": "-c default_transaction_read_only=on"},
                                   output=subprocess.PIPE, timeout=60).strip()
                except BackupError:
                    raise BackupError(f"{label} check failed") from None

            checks = (("row counts", counts), ("database constraints", constraints), ("role permissions", permissions))
            for label, path in checks:
                if check(label, path) != b"t":
                    raise BackupError(f"{label} check failed")
            verify_files(check("referenced files", references), files_root)
            return [label for label, _ in checks] + ["referenced files"]
        finally:
            execute([*psql, "-c", f'DROP DATABASE "{db}"'], env=env, timeout=30)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="mode", required=True)
    create_cmd = commands.add_parser("create")
    create_cmd.add_argument("artifact", type=Path)
    create_cmd.add_argument("--schema", required=True, action="append")
    verify_cmd = commands.add_parser("verify")
    verify_cmd.add_argument("artifact", type=Path)
    verify_cmd.add_argument("--identity", required=True, type=Path)
    verify_cmd.add_argument("--port", required=True, type=int)
    verify_cmd.add_argument("--user", required=True)
    verify_cmd.add_argument("--counts", required=True, type=Path)
    verify_cmd.add_argument("--constraints", required=True, type=Path)
    verify_cmd.add_argument("--permissions", required=True, type=Path)
    verify_cmd.add_argument("--references", required=True, type=Path)
    verify_cmd.add_argument("--files-root", required=True, type=Path)
    verify_cmd.add_argument("--schema-dump", type=Path, help="trusted schema-only custom dump with owners and grants")
    verify_cmd.add_argument("--template", default="template0",
                            help="local template database with trusted empty prerequisites (default: template0)")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        if args.mode == "create":
            database_url = os.environ.pop("BACKUP_DATABASE_URL", None)
            size = create(args.artifact, os.environ["BACKUP_AGE_RECIPIENT"], args.schema,
                          dict(os.environ), database_url=database_url)
            print(json.dumps({"status": "encrypted", "bytes": size}))
            return 0
        checks = verify(args.artifact, args.identity, args.port, args.user,
                        counts=args.counts, constraints=args.constraints, permissions=args.permissions,
                        references=args.references, files_root=args.files_root,
                        template=args.template, schema_dump=args.schema_dump)
        print(json.dumps({"status": "verified", "checks": checks}))
        return 0
    except BackupError as error:
        print(json.dumps({"status": "failed", "error": str(error)}))
        return 1
    except (OSError, KeyError, ValueError):
        print(json.dumps({"status": "invalid_backup_input"}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
