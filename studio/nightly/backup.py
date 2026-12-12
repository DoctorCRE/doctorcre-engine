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


def verify(artifact: Path, identity: Path, port: int, user: str, assertions: Path,
           *, template: str = "template0"):
    if not 1 <= port <= 65535:
        raise ValueError("invalid local PostgreSQL port")
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,62}", template):
        raise ValueError("invalid local PostgreSQL template")
    env = without_pg()
    env.update(PGHOST="127.0.0.1", PGPORT=str(port), PGUSER=user, PGCONNECT_TIMEOUT="5",
               PGDATABASE="postgres")
    db = f"nightly_restore_{uuid4().hex}"
    psql = ["psql", "-XqAtw", "-v", "ON_ERROR_STOP=1"]
    # Authenticate the entire ciphertext before giving pg_restore any bytes.
    with tempfile.TemporaryFile(dir=artifact.parent) as archive:
        execute(["age", "--decrypt", "--identity", str(identity), str(artifact.resolve())],
                output=archive)
        archive.seek(0)
        execute([*psql, "-c", f'CREATE DATABASE "{db}" TEMPLATE "{template}"'], env=env, timeout=30)
        try:
            restore_env = {**env, "PGDATABASE": db}
            restore = ["pg_restore", "--no-password", "--dbname", db, "--no-owner", "--no-privileges",
                       "--single-transaction"]
            # A schema-scoped dump of public recreates the schema present in template0.
            if template == "template0":
                restore.extend(["--clean", "--if-exists"])
            execute(restore, env=restore_env, stdin=archive)
            result = execute([*psql, "--single-transaction", "-f", str(assertions.resolve())],
                             env={**restore_env, "PGOPTIONS": "-c default_transaction_read_only=on"},
                             output=subprocess.PIPE, timeout=60)
            return result.strip() == b"t"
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
    verify_cmd.add_argument("--assertions", required=True, type=Path)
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
        valid = verify(args.artifact, args.identity, args.port, args.user, args.assertions,
                       template=args.template)
        print(json.dumps({"status": "verified" if valid else "assertions_failed"}))
        return int(not valid)
    except BackupError as error:
        print(json.dumps({"status": "failed", "error": str(error)}))
        return 1
    except (OSError, KeyError, ValueError):
        print(json.dumps({"status": "invalid_backup_input"}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
