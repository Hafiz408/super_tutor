from pydantic import BaseModel, Field
from typing import Literal


class ChatStreamRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=5000)
    tutoring_type: Literal["micro_learning", "teaching_a_kid", "advanced"]
    session_id: str = Field(max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")  # required; router loads notes from SQLite using this ID
    chat_reset_id: str | None = Field(default=None, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")  # optional; appended to agno session key so reset starts fresh history

    model_config = {"str_strip_whitespace": True}
