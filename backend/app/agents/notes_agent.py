from agno.agent import Agent
from agno.db.sqlite import SqliteDb
from app.agents.guardrails import SOURCE_RULES, validate_substantive_output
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
- Only state what the source supports, in terms no stronger than the source uses.
- Simple must still be true. If the short version would be wrong, name the part it applies to: "the first stage happens in X", not "it happens in X".
- Report a contradiction only when the source gives two different values for the same thing. Different thresholds for different situations or actions are not a contradiction: give each with its own condition.
- Include every threshold the source lists, in the list it belongs to, even if another part of the source omits it.
- Text taken from a PDF loses its table layout. Draw a table only if you are certain which column every value belongs to; otherwise state the results in sentences that name each value.
- Keep statements that limit what the material is for, such as "does not replace local policy".
- Keep qualifiers that affect safety, such as "talk to your doctor before stopping".
- Never shorten a list of warning signs or emergency steps.

**Format:**
- Use markdown headings (##, ###) that mirror the structure of the source
- Bold every key term on first use: **term**
- Use bullet points for lists of facts, steps, or examples
- Write prose sentences where the source makes an argument or explains a process
- Write equations as LaTeX: $...$ inline, $$...$$ on their own line. Write money as "5 dollars" or "USD 5", never with a dollar sign
- Adapt depth, vocabulary, and tone to match your role above

**Do not** comment on the source or on these notes, or include any preamble such as "Here are your notes:" — output the notes directly.""" + SOURCE_RULES,
    )
