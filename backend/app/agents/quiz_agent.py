from agno.agent import Agent
from agno.db.sqlite import SqliteDb
from app.agents.guardrails import SOURCE_RULES, validate_substantive_output
from app.agents.model_factory import get_model
from app.agents.personas import PERSONAS, TEST_SCOPE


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
{TEST_SCOPE[tutoring_type]}
Return ONLY a JSON array with no markdown fences, no explanation, no preamble.
Format exactly:
[
  {{
    "question": "Question text",
    "explanation": "One or two sentences on what the material says and why that settles it",
    "correct": "The one right answer",
    "wrong": ["Wrong answer", "Wrong answer", "Wrong answer"]
  }},
  ...
]
Rules:
- "correct" must agree with "explanation" and with the material, including every number, unit and condition
- Exactly 3 items in "wrong", each clearly wrong according to the material
- The four answers are shuffled before the student sees them: never write "all of the above", and never refer to an option by letter or position
- Ask about one specific thing. If a careful student could defend a second option, make the question narrower
- Say nothing stronger than the material does
- All four options must be plausible and similar in length and detail: the right one must not stand out
- Write equations as LaTeX between single $ signs, with every backslash doubled so the JSON is valid
- Generate 8-10 questions covering different concepts
- Adapt vocabulary and difficulty to match your role above.""" + SOURCE_RULES,
    )


def build_quiz_checker(db: SqliteDb | None = None) -> Agent:
    """Answers the finished quiz from the material alone, to catch wrong answer keys."""
    return Agent(
        name="QuizChecker",
        model=get_model(),
        db=db,
        enable_session_summaries=False,
        instructions="""You check a quiz against study material.
For each question, in order, decide which option the material supports, using only the material.
Return ONLY a JSON array with one integer per question: the 0-based index of the right option,
or -1 if none is right, more than one could be right, or the material does not settle it.""" + SOURCE_RULES,
    )
