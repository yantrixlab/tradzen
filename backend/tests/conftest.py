import os

import pytest


@pytest.fixture(autouse=True)
def _restore_app_settings():
    """The app reads its mode from QXS_* variables when it is imported. A test that switches sign-in on must not hand that to the tests after it, so they are put back here."""
    before = {k: v for k, v in os.environ.items() if k.startswith("QXS_")}
    yield
    for k in [k for k in os.environ if k.startswith("QXS_") and k not in before]:
        del os.environ[k]
    os.environ.update(before)
