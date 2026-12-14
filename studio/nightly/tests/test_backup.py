import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

import backup


@unittest.skipUnless(os.environ.get("NIGHTLY_TEST_PGPORT"), "requires disposable PostgreSQL")
class BackupTests(unittest.TestCase):
    def sql(self, database, command):
        return subprocess.run(
            ["psql", "-XqAtw", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1",
             "-p", os.environ["NIGHTLY_TEST_PGPORT"], "-U", "postgres", "-d", database,
             "-c", command],
            env={key: value for key, value in os.environ.items() if not key.startswith("PG")},
            capture_output=True, text=True, check=True,
        ).stdout.strip()

    def recovery_checks(self, root, *, counts="SELECT true", constraints="SELECT true",
                        permissions="SELECT true", references="SELECT '[]'"):
        checks = {}
        for name, sql in (("counts", counts), ("constraints", constraints),
                          ("permissions", permissions), ("references", references)):
            checks[name] = root / f"{name}.sql"
            checks[name].write_text(sql + ";\n")
        return checks | {"files_root": root}

    def verify_command(self, artifact, identity, checks):
        command = [sys.executable, "-B", backup.__file__, "verify", str(artifact),
                   "--identity", str(identity), "--port", os.environ["NIGHTLY_TEST_PGPORT"],
                   "--user", "postgres"]
        for name, path in checks.items():
            command.extend(["--" + name.replace("_", "-"), str(path)])
        return command

    def test_missing_schema_among_present_schemas_fails_without_publishing(self):
        with tempfile.TemporaryDirectory(dir=os.environ.get("NIGHTLY_TEST_TMP")) as tmp:
            root = Path(tmp)
            identity = root / "identity"
            subprocess.run(["age-keygen", "-o", identity], capture_output=True, check=True)
            recipient = subprocess.check_output(["age-keygen", "-y", identity], text=True).strip()
            artifact = root / "partial.dump.age"
            env = {key: value for key, value in os.environ.items() if not key.startswith("PG")}
            env.update(PGHOST="127.0.0.1", PGPORT=os.environ["NIGHTLY_TEST_PGPORT"],
                       PGUSER="postgres", PGDATABASE="postgres", BACKUP_AGE_RECIPIENT=recipient)
            result = subprocess.run(
                [sys.executable, "-B", backup.__file__, "create", str(artifact),
                 "--schema", "public", "--schema", "nonexistent_fixture_schema"],
                env=env, capture_output=True, text=True, timeout=20,
            )
            self.assertEqual(result.returncode, 1, result.stdout)
            receipt = json.loads(result.stdout)
            self.assertEqual(receipt["status"], "failed")
            self.assertIn("pg_dump failed", receipt["error"])
            self.assertFalse(artifact.exists())

    def test_encrypted_round_trip_checks_rows_constraints_permissions_and_files(self):
        for command in ("age", "age-keygen", "pg_dump", "pg_restore", "psql"):
            self.assertIsNotNone(shutil.which(command), command)
        port = os.environ["NIGHTLY_TEST_PGPORT"]
        source = f"nightly_source_{uuid4().hex}"

        self.sql("postgres", f'CREATE DATABASE "{source}"')
        self.addCleanup(self.sql, "postgres", f'DROP DATABASE "{source}"')
        self.sql(source, """
            CREATE SCHEMA fixture;
            CREATE TABLE fixture.record (id integer PRIMARY KEY, note text NOT NULL);
            INSERT INTO fixture.record VALUES (1, 'synthetic example'), (2, 'fixture row');
            GRANT USAGE ON SCHEMA fixture TO pg_monitor;
            GRANT SELECT ON fixture.record TO pg_monitor;
            CREATE TABLE public.backup_fixture (id integer PRIMARY KEY);
            INSERT INTO public.backup_fixture VALUES (3);
        """)
        with tempfile.TemporaryDirectory(dir=os.environ.get("NIGHTLY_TEST_TMP")) as tmp:
            root = Path(tmp)
            identity = root / "identity"
            subprocess.run(["age-keygen", "-o", identity], capture_output=True, check=True)
            recipient = subprocess.check_output(["age-keygen", "-y", identity], text=True).strip()
            artifact = root / "fixture.dump.age"
            backup.create(artifact, recipient, ["fixture", "public"], {
                "PGHOST": "127.0.0.1", "PGPORT": port, "PGUSER": "postgres", "PGDATABASE": source,
            })
            ciphertext = artifact.read_bytes()
            self.assertTrue(ciphertext.startswith(b"age-encryption.org/v1"))
            self.assertNotIn(b"synthetic example", ciphertext)
            self.assertEqual(artifact.stat().st_mode & 0o777, 0o600)
            checks = self.recovery_checks(root, counts="""
                SELECT (SELECT array_agg(note ORDER BY id) FROM fixture.record)
                       = ARRAY['synthetic example', 'fixture row']
                       AND (SELECT array_agg(id) FROM public.backup_fixture) = ARRAY[3]
            """, constraints="""
                SELECT EXISTS (SELECT FROM pg_constraint
                               WHERE conrelid = 'fixture.record'::regclass
                                 AND contype = 'p' AND convalidated)
            """, permissions="""
                SELECT has_table_privilege('pg_monitor', 'fixture.record', 'SELECT')
                   AND NOT has_table_privilege('pg_monitor', 'fixture.record', 'DELETE')
                   AND NOT has_database_privilege('pg_monitor', current_database(), 'CONNECT')
            """, references="""
                SELECT json_agg(id::text || '.pdf') FROM fixture.record
            """)
            (root / "1.pdf").write_bytes(b"fixture")
            command = self.verify_command(artifact, identity, checks)
            absent_file = subprocess.run(command, capture_output=True, text=True, timeout=20)
            self.assertEqual(absent_file.returncode, 1, absent_file.stdout)
            self.assertIn("referenced file unavailable", json.loads(absent_file.stdout)["error"])
            (root / "2.pdf").write_bytes(b"fixture")
            result = subprocess.run(command, capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(json.loads(result.stdout)["status"], "verified")
            self.assertEqual(json.loads(result.stdout)["checks"],
                             ["row counts", "database constraints", "role permissions", "referenced files"])

            for name, bad_sql, message in (
                ("counts", "SELECT count(*) = 3 FROM fixture.record", "row counts check failed"),
                ("constraints", "SELECT EXISTS (SELECT FROM pg_constraint "
                 "WHERE conrelid = 'fixture.record'::regclass AND contype = 'f')",
                 "database constraints check failed"),
                ("permissions", "SELECT has_table_privilege('pg_monitor', 'fixture.record', 'UPDATE')",
                 "role permissions check failed"),
            ):
                with self.subTest(check=name):
                    path = checks[name]
                    good_sql = path.read_text()
                    path.write_text(bad_sql)
                    result = subprocess.run(command, capture_output=True, text=True, timeout=20)
                    self.assertEqual(result.returncode, 1, result.stdout)
                    self.assertEqual(json.loads(result.stdout)["error"], message)
                    path.write_text(good_sql)

            identity.rename(root / "saved-identity")
            result = subprocess.run(command, capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 1, result.stdout)
            self.assertEqual(json.loads(result.stdout)["error"], "recovery encryption key unavailable")
            (root / "saved-identity").rename(identity)
            wrong_identity = root / "wrong-identity"
            subprocess.run(["age-keygen", "-o", wrong_identity], capture_output=True, check=True)
            with self.assertRaisesRegex(backup.BackupError, "backup decryption failed.*recovery encryption key"):
                backup.verify(artifact, wrong_identity, int(port), "postgres", **checks)
            with self.assertRaises(backup.BackupError):
                backup.create(artifact, recipient, ["fixture"], {})
            self.assertEqual(artifact.read_bytes(), ciphertext)
            missing = root / "missing.dump.age"
            with self.assertRaises(backup.BackupError):
                backup.create(missing, recipient, ["no_such_schema"], {
                    "PGHOST": "127.0.0.1", "PGPORT": port, "PGUSER": "postgres", "PGDATABASE": source,
                })
            self.assertFalse(missing.exists())
            artifact.write_bytes(ciphertext[:-10])
            with self.assertRaisesRegex(backup.BackupError, "backup decryption failed"):
                backup.verify(artifact, identity, int(port), "postgres", **checks)
            self.assertEqual(self.sql("postgres",
                                      "SELECT count(*) FROM pg_database WHERE datname LIKE 'nightly_restore_%'"), "0")

    def test_scoped_restore_uses_trusted_empty_prerequisites(self):
        port = os.environ["NIGHTLY_TEST_PGPORT"]
        source_id = uuid4()
        source = f"nightly_restore_{source_id.hex}"
        template = f"Nightly_Prereqs_{uuid4().hex}"
        self.sql("postgres", f'CREATE DATABASE "{template}" TEMPLATE template0')
        self.addCleanup(self.sql, "postgres", f'DROP DATABASE "{template}"')
        self.sql(template, "CREATE TABLE public.prerequisite (id integer PRIMARY KEY)")
        self.sql("postgres", f'CREATE DATABASE "{source}" TEMPLATE "{template}"')
        self.addCleanup(self.sql, "postgres", f'DROP DATABASE "{source}"')
        self.sql(source, """
            CREATE SCHEMA fixture;
            CREATE TABLE fixture.record (
                note text PRIMARY KEY, prerequisite_id integer REFERENCES public.prerequisite
            );
            INSERT INTO fixture.record (note) VALUES ('scoped backup');
        """)
        restore_databases = "SELECT datname FROM pg_database WHERE datname LIKE 'nightly_restore_%'"
        with tempfile.TemporaryDirectory(dir=os.environ.get("NIGHTLY_TEST_TMP")) as tmp:
            root = Path(tmp)
            identity = root / "identity"
            subprocess.run(["age-keygen", "-o", identity], capture_output=True, check=True)
            recipient = subprocess.check_output(["age-keygen", "-y", identity], text=True).strip()
            artifact = root / "scoped.dump.age"
            backup.create(artifact, recipient, ["fixture"], {
                "PGHOST": "127.0.0.1", "PGPORT": port, "PGUSER": "postgres", "PGDATABASE": source,
            })
            checks = self.recovery_checks(root, counts="""
                SELECT (SELECT array_agg(note) FROM fixture.record) = ARRAY['scoped backup']
                       AND NOT EXISTS (SELECT FROM public.prerequisite)
            """, constraints="""
                SELECT EXISTS (SELECT FROM pg_constraint
                               WHERE conrelid = 'fixture.record'::regclass
                                 AND confrelid = 'public.prerequisite'::regclass)
            """)
            with self.assertRaisesRegex(backup.BackupError, "^pg_restore failed$"):
                backup.verify(artifact, identity, int(port), "postgres", **checks)
            self.assertEqual(self.sql("postgres", restore_databases), source)

            command = [*self.verify_command(artifact, identity, checks), "--template"]
            result = subprocess.run([*command, template], capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(json.loads(result.stdout)["status"], "verified")
            self.assertEqual(self.sql("postgres", restore_databases), source)
            self.assertEqual(self.sql(template, "SELECT to_regnamespace('fixture') IS NULL"), "t")

            schema_dump = root / "schema.dump"
            subprocess.run(
                ["pg_dump", "-h", "127.0.0.1", "-p", port, "-U", "postgres", "-d", source,
                 "--schema=fixture", "--schema-only", "--format=custom", "--file", str(schema_dump)],
                capture_output=True, check=True,
            )
            result = subprocess.run([*command, template, "--schema-dump", str(schema_dump)],
                                    capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(json.loads(result.stdout)["status"], "verified")
            self.assertEqual(self.sql("postgres", restore_databases), source)

            self.sql(template, "CREATE SCHEMA fixture")
            with self.assertRaisesRegex(backup.BackupError, "^pg_restore failed$"):
                backup.verify(artifact, identity, int(port), "postgres", template=template, **checks)
            self.assertEqual(self.sql("postgres", restore_databases), source)

            for invalid in ('bad"name', "a" * 64):
                result = subprocess.run([*command, invalid], capture_output=True, text=True, timeout=20)
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertEqual(json.loads(result.stdout)["status"], "invalid_backup_input")

            with patch.object(backup, "uuid4", return_value=source_id):
                with self.assertRaisesRegex(backup.BackupError, "^psql failed$"):
                    backup.verify(artifact, identity, int(port), "postgres", template=template, **checks)
                artifact.write_bytes(artifact.read_bytes()[:-10])
                with self.assertRaisesRegex(backup.BackupError, "backup decryption failed"):
                    backup.verify(artifact, identity, int(port), "postgres", template=template, **checks)
            self.assertEqual(self.sql(source, "SELECT note FROM fixture.record"), "scoped backup")


class RehearsalIsolationTests(unittest.TestCase):
    def test_rejects_a_server_with_background_workers_before_restoring(self):
        with tempfile.TemporaryDirectory(dir=os.environ.get("NIGHTLY_TEST_TMP")) as tmp:
            root = Path(tmp)
            identity = root / "identity"
            identity.write_text("fixture")
            checks = dict.fromkeys(("counts", "constraints", "permissions", "references", "files_root"), root)
            with patch.object(backup, "execute", return_value=b"f\n") as execute:
                with self.assertRaisesRegex(backup.BackupError, "rehearsal schedulers must be disabled"):
                    backup.verify(root / "backup.age", identity, 1, "postgres", **checks)
            self.assertFalse(any("CREATE DATABASE" in " ".join(call.args[0]) for call in execute.call_args_list))


if __name__ == "__main__":
    unittest.main()
