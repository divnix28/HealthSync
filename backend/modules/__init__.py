"""Member 4 (Pod B): Clinical Workflows, Operational Routing & Demo Engine.

Exposes all five deliverable routers and a single `create_modules_router()` factory
for Member 3 to register onto the main FastAPI application inside `/backend/core/`.
Routers are imported lazily so pure algorithmic modules can be imported in minimal
environments without FastAPI installed.
"""

from __future__ import annotations

from typing import Any


def create_modules_router() -> Any:
    """Assemble all Member 4 FastAPI sub-routers under `/api/v1` paths."""
    from fastapi import APIRouter

    from .consultations.router import router as consultations_router
    from .demo.router import router as demo_router
    from .pharmacy.router import router as pharmacy_router
    from .routing.router import router as routing_router
    from .triage.router import router as triage_router

    combined = APIRouter()
    combined.include_router(triage_router)
    combined.include_router(routing_router)
    combined.include_router(consultations_router)
    combined.include_router(pharmacy_router)
    combined.include_router(demo_router)
    return combined


def __getattr__(name: str) -> Any:
    mapping = {
        "triage_router": ".triage.router",
        "routing_router": ".routing.router",
        "consultations_router": ".consultations.router",
        "pharmacy_router": ".pharmacy.router",
        "demo_router": ".demo.router",
    }
    if name in mapping:
        import importlib

        mod = importlib.import_module(mapping[name], __name__)
        return mod.router
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


__all__ = [
    "triage_router",
    "routing_router",
    "consultations_router",
    "pharmacy_router",
    "demo_router",
    "create_modules_router",
]
