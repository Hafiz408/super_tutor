import logging

from app.config import get_settings

logger = logging.getLogger("super_tutor.model_factory")

# SDK retries: handled by the OpenAI http client inside each agent.run() call.
# Step retries: handled by agno's Step(max_retries=) for whole-step failures.
_SDK_RETRIES = 2


# OpenAI-compatible endpoints for providers we call through the OpenAI client.
PROVIDER_BASE_URLS = {
    "groq": "https://api.groq.com/openai/v1",
    "mistral": "https://api.mistral.ai/v1",
    "openrouter": "https://openrouter.ai/api/v1",
}


def _build_model(provider: str, model_id: str, api_key: str, base_url: str = ""):
    if provider == "anthropic":
        from agno.models.anthropic import Claude
        # 8192 (agno default) cuts off notes for long documents mid-sentence.
        return Claude(id=model_id, api_key=api_key, max_tokens=32_000, timeout=500, client_params={"max_retries": 5})
    elif provider == "groq":
        from agno.models.groq import Groq
        try:
            return Groq(id=model_id, api_key=api_key, max_retries=_SDK_RETRIES)
        except TypeError:
            return Groq(id=model_id, api_key=api_key)
    elif provider == "openai":
        from agno.models.openai import OpenAIChat
        return OpenAIChat(id=model_id, api_key=api_key, max_retries=_SDK_RETRIES, base_url=base_url or None)
    elif provider == "mistral":
        from agno.models.mistral import MistralChat
        return MistralChat(id=model_id, api_key=api_key)
    else:
        from agno.models.openai import OpenAIChat
        kwargs = dict(id=model_id, api_key=api_key, max_retries=_SDK_RETRIES)
        base_url = base_url or PROVIDER_BASE_URLS.get(provider, "")
        if not base_url:
            # The OpenAI client would silently send the student's content to api.openai.com.
            raise ValueError(f"Unknown AGENT_PROVIDER '{provider}': set AGENT_BASE_URL")
        kwargs["base_url"] = base_url
        return OpenAIChat(**kwargs)


def get_model():
    settings = get_settings()
    provider = settings.agent_provider.lower()
    model_id = settings.agent_model
    api_key = settings.agent_api_key
    logger.debug("Model resolved: provider=%s model=%s", provider, model_id)
    return _build_model(provider, model_id, api_key, settings.agent_base_url)


def get_fallback_model():
    """Return fallback model if configured, else None."""
    settings = get_settings()
    if not settings.agent_fallback_provider or not settings.agent_fallback_model:
        return None
    provider = settings.agent_fallback_provider.lower()
    model_id = settings.agent_fallback_model
    api_key = settings.agent_fallback_api_key or settings.agent_api_key
    logger.debug("Fallback model resolved: provider=%s model=%s", provider, model_id)
    base_url = settings.agent_base_url if provider == settings.agent_provider.lower() else ""
    try:
        return _build_model(provider, model_id, api_key, base_url)
    except ValueError as e:  # a bad fallback must not take down a healthy primary
        logger.warning("Fallback model ignored: %s", e)
        return None
