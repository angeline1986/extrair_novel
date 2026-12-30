import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
import menu


class UpdateEpubMenuTest(unittest.TestCase):
    def test_main_menu_runs_update_with_selected_epubs(self):
        with tempfile.TemporaryDirectory() as temp:
            workflow = Path(temp)
            output = workflow / "output"
            output.mkdir()
            base = output / "STUN-X_BR_1-14.epub"
            update = output / "STUN-X_BR_12-29.epub"
            base.touch()
            update.touch()

            options = {item.number: item for section in menu.build_menu() for item in section.items}
            self.assertEqual(options[7].label, "Atualizar EPUB")

            with patch.object(menu, "DOCX_EPUB_WORKFLOW", workflow), patch(
                "builtins.input", side_effect=["1", "1", ""]
            ), patch.object(menu, "run_command", return_value=True) as run:
                options[7].action()

            command, cwd, description = run.call_args.args
            self.assertEqual(command, [
                "node", str(workflow / "scripts" / "updateEpub.js"), str(base.resolve()), str(update.resolve())
            ])
            self.assertEqual(cwd, menu.ROOT)
            self.assertEqual(description, "Atualizando EPUB por capítulos")


if __name__ == "__main__":
    unittest.main()
