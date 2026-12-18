from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from ..auth_utils import get_current_user
from ..db import get_db
from ..models import User
from ..rag_search import execute_semantic_rag_search

router = APIRouter(prefix="/api/search", tags=["search"])


@router.get("/semantic")
def semantic_workspace_search(
    q: str = Query("", description="Natural language or keyword search query"),
    types: Optional[str] = Query(
        None,
        description="Optional comma-separated filter: template,campaign,contact,reply,draft,sent_mail",
    ),
    limit: int = Query(25, ge=1, le=60),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Authenticated Semantic RAG search strictly scoped to records visible to `current_user`."""
    parsed_types = (
        [t.strip() for t in types.split(",") if t.strip()]
        if types
        else None
    )
    return execute_semantic_rag_search(
        db=db,
        query=q,
        current_user=current_user,
        entity_types=parsed_types,
        limit=limit,
    )
