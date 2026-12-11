"""ASGI entry point.

Run locally:  uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
"""

from app.factory import create_app

app = create_app()
