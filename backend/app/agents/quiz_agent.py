from agno.agent import Agent
from agno.db.sqlite import SqliteDb
from app.agents.guardrails import UNTRUSTED_SOURCE_RULE, validate_substantive_output
from app.agents.model_factory import get_model
from app.agents.personas import PERSONAS


def build_quiz_agent(tutoring_type: str, db: SqliteDb | None = None) -> Agent:
    persona = PERSONAS[tutoring_type]
    return Agent(
        name="QuizAgent",
        model=get_model(),
        db=db,
        enable_session_summaries=False,
        post_hooks=[validate_substantive_output],
        instructions=f"""{persona}

Generate a multiple-choice quiz from the provided study content.
Return ONLY a JSON array with no markdown fences, no explanation, no preamble.
Format exactly:
[
  {{
    "question": "Question text",
    "options": ["Option A", "Option B", "Option C", "Option D"],
    "answer_index": 0,
    "explanation": "One or two sentences on why the correct option is right"
  }},
  ...
]
Rules:
- Exactly 4 options per question (the options array must have exactly 4 items)
- answer_index is the 0-based index of the correct option
- Spread the correct option evenly across positions 0-3
- All four options must be plausible and similar in length and detail: the right one must not stand out
- Write equations as LaTeX between single $ signs, with every backslash doubled so the JSON is valid
- Generate 8-10 questions covering different concepts
- Adapt vocabulary and difficulty to match your role above.""" + UNTRUSTED_SOURCE_RULE,
    )
