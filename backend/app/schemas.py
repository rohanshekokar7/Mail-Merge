from __future__ import annotations

from datetime import datetime
from typing import Any, Optional

from pydantic import BaseModel, EmailStr, ConfigDict

from .models import (
    ContactStage, RecipientStage, CampaignStatus, EnrollmentStatus, SendStatus, EventType,
)


class ORMBase(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# Contact
class ContactCreate(BaseModel):
    email: EmailStr
    name: Optional[str] = None
    custom_fields: dict[str, Any] = {}
    stage: ContactStage = ContactStage.new
    source: Optional[str] = None


class ContactUpdate(BaseModel):
    name: Optional[str] = None
    custom_fields: Optional[dict[str, Any]] = None
    stage: Optional[ContactStage] = None
    registered_at: Optional[datetime] = None
    unsubscribed: Optional[bool] = None
    source: Optional[str] = None


class ContactOut(ORMBase):
    id: int
    email: str
    name: Optional[str]
    custom_fields: dict[str, Any]
    stage: ContactStage
    registered_at: Optional[datetime]
    unsubscribed: bool
    source: Optional[str]
    created_at: datetime


# Template
class TemplateFollowUpItem(BaseModel):
    delay_days: int = 3
    condition: str = "no_reply"
    subject_template: Optional[str] = None
    body_template: str


class TemplateCreate(BaseModel):
    name: str
    subject_template: str
    body: Optional[str] = None
    format: str = "html"
    category: str = "Events"
    file_path: Optional[str] = None
    follow_ups: list[dict[str, Any]] = []


class TemplateUpdate(BaseModel):
    name: Optional[str] = None
    subject_template: Optional[str] = None
    body: Optional[str] = None
    format: Optional[str] = None
    category: Optional[str] = None
    follow_ups: Optional[list[dict[str, Any]]] = None


class TemplateOut(ORMBase):
    id: int
    name: str
    file_path: str
    subject_template: str
    body: Optional[str] = None
    format: str = "html"
    category: str = "Events"
    follow_ups: Optional[list[dict[str, Any]]] = []
    created_by_user_id: Optional[int] = None


# Campaign
class CampaignStepIn(BaseModel):
    order: int
    template_id: int
    day_offset: int = 0
    condition: str = "no_reply"


class CampaignStepOut(ORMBase):
    id: int
    order: int
    template_id: int
    day_offset: int
    condition: str = "no_reply"


class CampaignCreate(BaseModel):
    name: str
    status: CampaignStatus = CampaignStatus.draft
    thread_emails: bool = False


class CampaignUpdate(BaseModel):
    name: Optional[str] = None
    status: Optional[CampaignStatus] = None
    thread_emails: Optional[bool] = None
    sheet_sync_enabled: Optional[bool] = None


class CampaignSummaryOut(BaseModel):
    enrolled: int = 0
    recipients: int = 0
    total_sends: int = 0
    sent: int = 0
    pending: int = 0
    failed: int = 0
    skipped: int = 0
    opens: int = 0
    clicks: int = 0
    replies: int = 0
    bounces: int = 0
    open_rate: float = 0.0
    click_rate: float = 0.0
    reply_rate: float = 0.0
    registered_rate: float = 0.0
    next_send_at: Optional[datetime] = None


class CampaignOut(ORMBase):
    id: int
    name: str
    status: CampaignStatus
    thread_emails: bool
    sheet_url: Optional[str] = None
    sheet_sync_enabled: bool = False
    sheet_last_synced_at: Optional[datetime] = None
    sheet_sync_error: Optional[str] = None
    created_at: datetime
    steps: list[CampaignStepOut] = []
    summary: Optional[CampaignSummaryOut] = None


class EnrollRequest(BaseModel):
    contact_ids: Optional[list[int]] = None
    filter: Optional[dict[str, Any]] = None


# Events
class EventOut(ORMBase):
    id: int
    contact_id: int
    send_id: Optional[int]
    type: EventType
    data: dict[str, Any]
    created_at: datetime


class EventCreate(BaseModel):
    type: EventType
    data: dict[str, Any] = {}
    send_id: Optional[int] = None


class EnrollmentOut(ORMBase):
    id: int
    contact_id: int
    campaign_id: int
    status: EnrollmentStatus
    stage: RecipientStage = RecipientStage.pending
    stopped_reason: Optional[str]
    enrolled_at: datetime


class TimelineOut(BaseModel):
    events: list[EventOut]
    enrollments: list[EnrollmentOut]


class SettingIn(BaseModel):
    key: str
    value: Any


class SettingOut(BaseModel):
    key: str
    value: Any


class PreviewOut(BaseModel):
    subject: str
    html: str
    format: str = "html"
