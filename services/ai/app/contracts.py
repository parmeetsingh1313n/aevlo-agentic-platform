"""Private HTTP contracts shared with the Next.js adapters."""

from datetime import datetime
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


Mode = Literal["automatic", "playwright", "steel"]
ToolName = Annotated[str, Field(min_length=1, max_length=180, pattern=r"^\S+$")]
Summary = Annotated[str, Field(min_length=1, max_length=1200, pattern=r"\S")]


class ConversationMessage(StrictModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=20000, pattern=r"\S")


class Tool(StrictModel):
    name: ToolName
    description: str = Field(max_length=1500)


class Integration(StrictModel):
    slug: str
    name: str
    description: str = Field(max_length=1500)


class AvailableIntegration(Integration):
    category: str


class Readiness(StrictModel):
    slug: str
    enabled: bool
    connection: Literal["ready", "not_connected", "unavailable", "not_enabled"]


class Memory(StrictModel):
    category: Literal["preference", "fact", "goal", "constraint"]
    text: str
    pinned: bool


class ActiveTask(StrictModel):
    mode: Mode
    summary: Summary
    scope: str | None = Field(default=None, max_length=16000)
    connectedTools: list[ToolName] | None = Field(default=None, max_length=60)
    workflow: Literal["tools", "browser_and_tools"] | None = None
    pendingInstructions: list[str] | None = Field(default=None, max_length=40)
    methodPending: bool | None = None


class BrowserAvailability(StrictModel):
    playwright: bool
    steel: bool


class AssessmentRequest(StrictModel):
    conversation: list[ConversationMessage] = Field(min_length=1, max_length=100)
    executableTools: list[Tool] = Field(default_factory=list, max_length=160)
    previousConversation: str | None = Field(default=None, max_length=20000)
    liveBrowser: Literal["playwright", "steel"] | None = None
    savedMemories: list[Memory] = Field(default_factory=list, max_length=40)
    readyIntegrations: list[Integration] = Field(default_factory=list, max_length=160)
    availableIntegrations: list[AvailableIntegration] = Field(default_factory=list, max_length=160)
    integrationReadiness: list[Readiness] = Field(default_factory=list, max_length=160)
    activeTask: ActiveTask | None = None
    executionPreference: Mode | None = None
    browserAvailability: BrowserAvailability | None = None
    steering: bool = False

    @model_validator(mode="after")
    def valid_context(self) -> Self:
        if self.conversation[-1].role != "user":
            raise ValueError("missing user request")
        if len({tool.name for tool in self.executableTools}) != len(self.executableTools):
            raise ValueError("duplicate tool")
        return self


class AssessmentResult(StrictModel):
    kind: Literal["conversation", "task"]
    summary: Summary
    matchingTools: list[ToolName] = Field(max_length=60)
    continuesTask: bool | None = None
    requestedMode: Mode | None = None
    prefersConnectedTools: bool | None = None
    requiresBrowser: bool | None = None

    def checked(self, request: AssessmentRequest) -> Self:
        if any(getattr(self, key) is None for key in self.model_fields_set):
            raise ValueError("optional fields must be omitted if unknown")
        allowed = {tool.name for tool in request.executableTools}
        selected = set(self.matchingTools)
        if len(selected) != len(self.matchingTools) or not selected <= allowed:
            raise ValueError("invalid tool selection")
        if self.continuesTask and request.activeTask is None:
            raise ValueError("no active task")
        if self.kind == "conversation":
            self.matchingTools = []
            self.requestedMode = self.prefersConnectedTools = self.requiresBrowser = None
        self.summary = self.summary.strip()
        return self


FieldName = Annotated[str, Field(pattern=r"^[A-Za-z][A-Za-z0-9_]{0,63}$")]
Status = Annotated[
    str, Field(min_length=1, max_length=1000, pattern=r"^[^\x00-\x1f\x7f]*\S[^\x00-\x1f\x7f]*$")
]


class NewRecords(StrictModel):
    type: Literal["new-records"]


class Threshold(StrictModel):
    type: Literal["threshold"]
    field: FieldName
    operator: Literal["gt", "gte", "lt", "lte", "eq"]
    value: int | float


class Transition(StrictModel):
    type: Literal["status-transition"]
    field: FieldName
    from_value: Status | None = Field(default=None, alias="from")
    to: Status


class SectionChange(StrictModel):
    type: Literal["section-change"]
    fields: list[FieldName] | None = Field(default=None, min_length=1, max_length=16)


class Overdue(StrictModel):
    type: Literal["overdue"]
    field: FieldName
    graceMinutes: int | None = Field(default=None, ge=0, le=10080)


def instant(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None or "T" not in value:
        raise ValueError("expected timestamp with timezone")
    return parsed


class Record(StrictModel):
    id: str = Field(min_length=1, max_length=4032, pattern=r"\S")
    values: dict[FieldName, Annotated[str, Field(min_length=1, max_length=4000)] | int | float] = (
        Field(min_length=1, max_length=16)
    )


class Snapshot(StrictModel):
    observedAt: str
    records: list[Record] = Field(max_length=500)
    complete: bool
    authenticationVerified: bool
    emptyConfirmed: bool = False

    @model_validator(mode="after")
    def verified(self) -> Self:
        instant(self.observedAt)
        if not self.complete or not self.authenticationVerified:
            raise ValueError("unverified snapshot")
        if not self.records and not self.emptyConfirmed:
            raise ValueError("unconfirmed empty observation")
        if len({item.id for item in self.records}) != len(self.records):
            raise ValueError("duplicate record")
        return self


class MonitorRequest(StrictModel):
    condition: NewRecords | Threshold | Transition | SectionChange | Overdue = Field(
        discriminator="type"
    )
    instructions: str = Field(min_length=1, max_length=4000, pattern=r"\S")
    baseline: Snapshot | None
    current: Snapshot

    @model_validator(mode="after")
    def check_observations(self) -> Self:
        watch = self.condition
        if any(getattr(watch, key) is None for key in watch.model_fields_set):
            raise ValueError("null rule parameter")
        if self.baseline and instant(self.current.observedAt) < instant(self.baseline.observedAt):
            raise ValueError("stale observation")
        fields = watch.fields if isinstance(watch, SectionChange) else None
        if fields and len(set(fields)) != len(fields):
            raise ValueError("duplicate field")
        for snapshot in (self.baseline, self.current):
            if not snapshot:
                continue
            for record in snapshot.records:
                if fields and not set(fields) <= record.values.keys():
                    raise ValueError("missing field")
                if isinstance(watch, (Threshold, Transition, Overdue)):
                    value = record.values.get(watch.field)
                    if isinstance(watch, Threshold):
                        if not isinstance(value, (int, float)):
                            raise ValueError("expected number")
                    elif not isinstance(value, str):
                        raise ValueError("expected text")
                    elif isinstance(watch, Overdue):
                        instant(value)
        return self


class MonitorResult(StrictModel):
    matched: bool
    message: str = Field(min_length=1, max_length=2000, pattern=r"\S")
