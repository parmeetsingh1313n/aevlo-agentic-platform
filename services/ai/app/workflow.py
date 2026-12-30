"""The app owns the durable interrupt. Only authenticated callers can resume."""

import hashlib
import json
from typing import Literal, TypedDict

from fastapi import HTTPException
from langgraph.graph import END, START, StateGraph
from pydantic import Field

from .answers import Answer, Question, answer_question
from .guardrails import PolicyReceipt, policy
from .observability import current
from .provider import MODEL

GRAPH_VERSION = "knowledge-readonly-v1"


class WorkflowInput(Question):
    requestId: str = Field(pattern=r"^[A-Za-z0-9._:-]{1,80}$")
    ownerRef: str = Field(pattern=r"^opaque:[A-Za-z0-9._:-]{1,128}$")

    def scope(self) -> str:
        bound = [GRAPH_VERSION, MODEL, self.requestId, self.ownerRef, self.question, self.passages]
        return hashlib.sha256(
            json.dumps(bound, ensure_ascii=False, separators=(",", ":")).encode()
        ).hexdigest()


class WorkflowRunRequest(WorkflowInput):
    requireApproval: bool = False


class WorkflowResumeRequest(WorkflowInput):
    approvedScope: str = Field(pattern=r"^[0-9a-f]{64}$")


Step = Literal["validate", "retrieve", "approval", "answer", "verify"]


class WorkflowResult(Answer):
    requestId: str
    graphVersion: str = GRAPH_VERSION
    scope: str
    status: Literal["waiting_approval", "succeeded", "failed"]
    steps: list[Step] = Field(max_length=5)
    receipts: list[PolicyReceipt] = Field(max_length=3)


class State(TypedDict, total=False):
    payload: WorkflowRunRequest | WorkflowResumeRequest
    evidence: Question
    result: Answer
    status: str
    receipts: list[PolicyReceipt]
    steps: list[Step]


def build_graph(client):
    def validate(state: State):
        data = state["payload"]
        check = policy(data.question, *data.passages)
        if isinstance(data, WorkflowResumeRequest) and data.scope() != data.approvedScope:
            raise HTTPException(409, "Reviewed sources changed")
        return {
            "steps": ["validate"],
            "receipts": [check],
            "status": "failed" if check.decision == "block" else "ready",
        }

    def retrieve(state: State):
        data = state["payload"]
        # Ranking and ownership live in PostgreSQL. Preserve passage order for citations.
        return {
            "steps": [*state["steps"], "retrieve"],
            "evidence": Question(question=data.question, passages=data.passages),
        }

    def approval(state: State):
        return {"steps": [*state["steps"], "approval"], "status": "waiting_approval"}

    async def answer(state: State):
        result = await answer_question(client, state["evidence"])
        return {"steps": [*state["steps"], "answer"], "result": result}

    def verify(state: State):
        result = state["result"]
        check = PolicyReceipt(
            decision="allow", code="QUOTE_VERIFIED" if result.citations else "NO_EVIDENCE"
        )
        return {
            "steps": [*state["steps"], "verify"],
            "status": "succeeded",
            "receipts": [*state["receipts"], check],
        }

    graph = StateGraph(State)
    for node in (validate, retrieve, approval, answer, verify):
        graph.add_node(node.__name__, node)
    graph.add_edge(START, "validate")
    graph.add_conditional_edges(
        "validate", lambda s: END if s["status"] == "failed" else "retrieve"
    )
    graph.add_conditional_edges(
        "retrieve",
        lambda s: "approval" if getattr(s["payload"], "requireApproval", False) else "answer",
    )
    graph.add_edge("approval", END)
    graph.add_edge("answer", "verify")
    graph.add_edge("verify", END)
    return graph.compile(name=GRAPH_VERSION)


async def run_workflow(
    graph, payload: WorkflowRunRequest | WorkflowResumeRequest
) -> WorkflowResult:
    span = current.get()
    if span:
        span.version = GRAPH_VERSION
    state = await graph.ainvoke({"payload": payload}, config={"recursion_limit": 8})
    result = state.get("result", Answer(answer="", citations=[]))
    if span:
        span.outcome = state["status"]
        span.steps = state["steps"]
    return WorkflowResult(
        requestId=payload.requestId,
        scope=payload.scope(),
        steps=state["steps"],
        receipts=state["receipts"],
        status=state["status"],
        answer=result.answer,
        citations=result.citations,
    )
