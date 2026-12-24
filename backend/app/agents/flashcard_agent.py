from agno.agent import Agent
from agno.db.sqlite import SqliteDb
from app.agents.guardrails import SOURCE_RULES, validate_substantive_output
from app.agents.model_factory import get_model
from app.agents.personas import PERSONAS, TEST_SCOPE


def build_flashcard_agent(tutoring_type: str, db: SqliteDb | None = None) -> Agent:
    persona = PERSONAS[tutoring_type]
    return Agent(
        name="FlashcardAgent",
        model=get_model(),
        db=db,
        enable_session_summaries=False,
        post_hooks=[validate_substantive_output],
        instructions=f"""{persona}

Generate flashcards from the provided study content.
{TEST_SCOPE[tutoring_type]}
Return ONLY a JSON array with no markdown fences, no explanation, no preamble.
Format exactly:
[
  {{"front": "Question or term", "back": "Answer or definition"}},
  ...
]
Generate 8-12 flashcards covering the key concepts.
Test the ideas that matter, not obscure vocabulary. Use the same names and abbreviations as the source.
If a card gives warning signs, emergency steps or any other list, include every item in the source, or write "for example".
Write equations as LaTeX between single $ signs, with every backslash doubled so the JSON is valid.
Adapt vocabulary and complexity to match your role above.""" + SOURCE_RULES,
    )
