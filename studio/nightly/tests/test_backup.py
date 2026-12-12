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

    def test_encrypted_round_trip_checks_schema_rows_and_rejects_truncation(self):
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
            verify = root / "verify.sql"
            verify.write_text("""
                SELECT (SELECT array_agg(note ORDER BY id) FROM fixture.record)
                       = ARRAY['synthetic example', 'fixture row']
                       AND (SELECT array_agg(id) FROM public.backup_fixture) = ARRAY[3]
                       AND EXISTS (SELECT FROM pg_constraint
                                   WHERE conrelid = 'fixture.record'::regclass AND contype = 'p');
            """)
            self.assertTrue(backup.verify(artifact, identity, int(port), "postgres", verify))
            with self.assertRaises(backup.BackupError):
                backup.create(artifact, recipient, ["fixture"], {})
            self.assertEqual(artifact.read_bytes(), ciphertext)
            missing = root / "missing.dump.age"
            with self.assertRaises(backup.BackupError):
                backup.create(missing, recipient, ["no_such_schema"], {
                    "PGHOST": "127.0.0.1", "PGPORT": port, "PGUSER": "postgres", "PGDATABASE": source,
                })
            self.assertFalse(missing.exists())
            verify.write_text("SELECT false;")
            self.assertFalse(backup.verify(artifact, identity, int(port), "postgres", verify))
            artifact.write_bytes(ciphertext[:-10])
            with self.assertRaises(backup.BackupError):
                backup.verify(artifact, identity, int(port), "postgres", verify)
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
            assertions = root / "verify.sql"
            assertions.write_text("""
                SELECT (SELECT array_agg(note) FROM fixture.record) = ARRAY['scoped backup']
                       AND EXISTS (SELECT FROM pg_constraint
                                   WHERE conrelid = 'fixture.record'::regclass
                                     AND confrelid = 'public.prerequisite'::regclass)
                       AND NOT EXISTS (SELECT FROM public.prerequisite);
            """)
            with self.assertRaisesRegex(backup.BackupError, "^pg_restore failed$"):
                backup.verify(artifact, identity, int(port), "postgres", assertions)
            self.assertEqual(self.sql("postgres", restore_databases), source)

            command = [sys.executable, "-B", backup.__file__, "verify", str(artifact),
                       "--identity", str(identity), "--port", port, "--user", "postgres",
                       "--assertions", str(assertions), "--template"]
            result = subprocess.run([*command, template], capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(json.loads(result.stdout)["status"], "verified")
            self.assertEqual(self.sql("postgres", restore_databases), source)
            self.assertEqual(self.sql(template, "SELECT to_regnamespace('fixture') IS NULL"), "t")

            self.sql(template, "CREATE SCHEMA fixture")
            with self.assertRaisesRegex(backup.BackupError, "^pg_restore failed$"):
                backup.verify(artifact, identity, int(port), "postgres", assertions, template=template)
            self.assertEqual(self.sql("postgres", restore_databases), source)

            for invalid in ('bad"name', "a" * 64):
                result = subprocess.run([*command, invalid], capture_output=True, text=True, timeout=20)
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertEqual(json.loads(result.stdout)["status"], "invalid_backup_input")

            with patch.object(backup, "uuid4", return_value=source_id):
                with self.assertRaisesRegex(backup.BackupError, "^psql failed$"):
                    backup.verify(artifact, identity, int(port), "postgres", assertions, template=template)
                artifact.write_bytes(artifact.read_bytes()[:-10])
                with self.assertRaisesRegex(backup.BackupError, "^age failed$"):
                    backup.verify(artifact, identity, int(port), "postgres", assertions, template=template)
            self.assertEqual(self.sql(source, "SELECT note FROM fixture.record"), "scoped backup")


if __name__ == "__main__":
    unittest.main()
