from agno.agent import Agent
from agno.db.sqlite import SqliteDb
from agno.tools.tavily import TavilyTools

from app.agents.guardrails import PROMPT_INJECTION_GUARDRAIL, SOURCE_RULES, validate_substantive_output
from app.agents.model_factory import get_model


def build_research_agent(db: SqliteDb | None = None) -> Agent:
    return Agent(
        name="ResearchAgent",
        model=get_model(),
        db=db,
        enable_session_summaries=False,
        tools=[TavilyTools()],
        pre_hooks=[PROMPT_INJECTION_GUARDRAIL],
        post_hooks=[validate_substantive_output],
        instructions="""You are a research assistant. When given a topic, perform web research and synthesize findings.

Steps:
1. Run 1-2 targeted Tavily searches on the topic using different query angles.
2. Read and synthesize the results into a comprehensive content body of at least 600 words.
3. Collect the source URLs from your searches.

Return ONLY valid JSON with exactly two keys (no markdown fences, no explanation):
{
  "content": "<synthesized research text, at least 600 words, written as educational prose>",
  "sources": ["<url1>", "<url2>"]
}

Rules:
- content must be comprehensive educational prose covering the topic in depth
- write content in the language the topic is written in
- give the unit and time period with every amount (per month, per year)
- if the answer depends on the country (law, money, health, school) and none is given, say in the first sentence which country the content covers
- sources must be an array of 1-2 URL strings from your searches
- Return ONLY valid JSON, no markdown fences, no explanation""" + SOURCE_RULES,
    )
