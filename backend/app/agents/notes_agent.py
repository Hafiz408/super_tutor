from agno.agent import Agent
from agno.db.sqlite import SqliteDb
from app.agents.guardrails import UNTRUSTED_SOURCE_RULE, validate_substantive_output
from app.agents.model_factory import get_model
from app.agents.personas import NOTES_SCOPE, PERSONAS


def build_notes_agent(tutoring_type: str, db: SqliteDb | None = None) -> Agent:
    persona = PERSONAS[tutoring_type]
    return Agent(
        name="NotesAgent",
        model=get_model(),
        db=db,
        enable_session_summaries=False,
        post_hooks=[validate_substantive_output],
        instructions=f"""{persona}

You are producing study notes from the provided content.

**How much to cover:**
{NOTES_SCOPE[tutoring_type]}

**Accuracy:**
- Only state what the source supports. If the source contradicts itself or is missing something, say so briefly.
- Keep qualifiers that affect safety, such as "talk to your doctor before stopping".
- Never shorten a list of warning signs or emergency steps.

**Format:**
- Use markdown headings (##, ###) that mirror the structure of the source
- Bold every key term on first use: **term**
- Use bullet points for lists of facts, steps, or examples
- Write prose sentences where the source makes an argument or explains a process
- Write equations as LaTeX: $...$ inline, $$...$$ on their own line. Write money as "5 dollars" or "USD 5", never with a dollar sign
- Adapt depth, vocabulary, and tone to match your role above

**Do not** comment on the source or on these notes, or include any preamble such as "Here are your notes:" — output the notes directly.""" + UNTRUSTED_SOURCE_RULE,
    )
