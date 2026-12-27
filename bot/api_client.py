"""Async HTTP client for HealthSync city-agnostic backend APIs.

Strictly follows the Coordinate Order Law (`{ "lat", "lng" }` JSON objects) and
preserves HTTP status codes (409 Conflict, 422 Validation) for graceful UX.
"""

from __future__ import annotations

from typing import Any

import httpx


class ApiClientError(Exception):
    """Typed error preserving HTTP status and backend detail text."""

    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail

    @property
    def is_conflict(self) -> bool:
        return self.status_code == 409

    @property
    def is_unreachable(self) -> bool:
        return self.status_code == 0 or self.status_code in (502, 503, 504)


def _extract_detail(status_code: int, response: httpx.Response) -> str:
    try:
        payload = response.json()
    except ValueError:
        text = response.text.strip()
        return text[:240] if text else f"HTTP {status_code}"

    if isinstance(payload, dict):
        detail = payload.get("detail")
        if isinstance(detail, str) and detail.strip():
            return detail.strip()
        if isinstance(detail, list) and detail:
            msgs = [
                str(item.get("msg", item)) if isinstance(item, dict) else str(item)
                for item in detail
            ]
            joined = "; ".join(m for m in msgs if m)
            if joined:
                return joined
        msg = payload.get("message")
        if isinstance(msg, str) and msg.strip():
            return msg.strip()
    return f"HTTP {status_code}"


def _normalize_locality(raw: dict[str, Any]) -> dict[str, Any] | None:
    ward_id = str(raw.get("ward_id") or "").strip()
    if not ward_id:
        return None
    label = (
        str(raw.get("locality_name") or "").strip()
        or str(raw.get("display_name") or "").strip()
        or str(raw.get("alias") or "").strip()
        or str(raw.get("name") or "").strip()
        or str(raw.get("ward_name") or "").strip()
        or ward_id
    )
    centroid_raw = raw.get("centroid") or raw.get("location")
    coords: dict[str, float] | None = None
    if isinstance(centroid_raw, dict):
        lat = centroid_raw.get("lat")
        lng = centroid_raw.get("lng")
        if isinstance(lat, (int, float)) and isinstance(lng, (int, float)):
            coords = {"lat": float(lat), "lng": float(lng)}
    return {
        "ward_id": ward_id,
        "label": label,
        "ward_name": str(raw.get("ward_name") or "").strip() or None,
        "coords": coords,
    }


class HealthSyncApiClient:
    """Async API client shared across bot handlers with a pooled `httpx.AsyncClient`."""

    def __init__(self, base_url: str, timeout_seconds: float = 12.0) -> None:
        self.base_url = base_url.rstrip("/")
        self._client = httpx.AsyncClient(
            base_url=self.base_url,
            timeout=httpx.Timeout(timeout_seconds),
            headers={"Accept": "application/json"},
        )

    async def close(self) -> None:
        await self._client.aclose()

    async def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
    ) -> Any:
        try:
            response = await self._client.request(
                method,
                path,
                params=params,
                json=json_body,
            )
        except httpx.TimeoutException as exc:
            raise ApiClientError(504, "Backend request timed out.") from exc
        except httpx.RequestError as exc:
            raise ApiClientError(0, f"Backend unreachable: {exc}") from exc

        if response.status_code >= 400:
            raise ApiClientError(
                response.status_code,
                _extract_detail(response.status_code, response),
            )

        if response.status_code == 204:
            return None
        try:
            return response.json()
        except ValueError as exc:
            raise ApiClientError(502, "Backend returned invalid JSON.") from exc

    # ------------------------------------------------------------------
    # Geo & Region Metadata (Member 3)
    # ------------------------------------------------------------------

    async def get_region_meta(self) -> dict[str, Any]:
        return await self._request("GET", "/api/v1/geo/region-meta")

    async def resolve_ward(self, lat: float, lng: float) -> dict[str, Any]:
        return await self._request(
            "GET",
            "/api/v1/geo/resolve-ward",
            params={"lat": lat, "lng": lng},
        )

    async def search_localities(self, query: str) -> list[dict[str, Any]]:
        trimmed = query.strip()
        if not trimmed:
            return []
        raw = await self._request(
            "GET",
            "/api/v1/geo/wards/search",
            params={"q": trimmed},
        )
        items: list[Any]
        if isinstance(raw, list):
            items = raw
        elif isinstance(raw, dict):
            items = (
                raw.get("results")
                or raw.get("wards")
                or raw.get("items")
                or []
            )
        else:
            items = []

        normalized: list[dict[str, Any]] = []
        for entry in items:
            if isinstance(entry, dict):
                parsed = _normalize_locality(entry)
                if parsed:
                    normalized.append(parsed)
        return normalized

    # ------------------------------------------------------------------
    # Triage, Doctors & Emergency Routing (Member 4)
    # ------------------------------------------------------------------

    async def assess_triage(self, payload: dict[str, Any]) -> dict[str, Any]:
        return await self._request("POST", "/api/v1/triage/assess", json_body=payload)

    async def get_available_doctors(
        self,
        *,
        language: str | None = None,
        specialty: str | None = None,
    ) -> dict[str, Any]:
        params: dict[str, Any] = {}
        if language:
            params["language"] = language
        if specialty:
            params["specialty"] = specialty
        return await self._request("GET", "/api/v1/doctors/available", params=params)

    async def get_ranked_hospitals(
        self,
        *,
        lat: float,
        lng: float,
        need: str,
    ) -> dict[str, Any]:
        return await self._request(
            "GET",
            "/api/v1/routing/hospitals",
            params={"lat": lat, "lng": lng, "need": need},
        )

    async def reserve_bed(
        self,
        *,
        hospital_id: str,
        need: str,
        triage_session_id: str | None = None,
        patient_ref: str | None = None,
        hold_minutes: int = 15,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {
            "hospital_id": hospital_id,
            "need": need,
            "hold_minutes": hold_minutes,
        }
        if triage_session_id:
            body["triage_session_id"] = triage_session_id
        if patient_ref:
            body["patient_ref"] = patient_ref
        return await self._request("POST", "/api/v1/routing/reserve-bed", json_body=body)
