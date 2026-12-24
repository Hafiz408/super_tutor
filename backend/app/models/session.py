import random
from pydantic import BaseModel, Field, HttpUrl, model_validator
from typing import Optional, List, Literal


TutoringType = Literal["micro_learning", "teaching_a_kid", "advanced"]

SessionType = Literal["url", "topic", "paste", "upload"]


class SessionRequest(BaseModel):
    url: Optional[HttpUrl] = None
    paste_text: Optional[str] = Field(default=None, max_length=200_000)
    topic_description: Optional[str] = Field(default=None, max_length=1000)
    tutoring_type: TutoringType
    focus_prompt: Optional[str] = Field(default=None, max_length=500)
    generate_flashcards: bool = False
    generate_quiz: bool = False

    model_config = {"str_strip_whitespace": True}

    @model_validator(mode="after")
    def exactly_one_source(self) -> "SessionRequest":
        if sum(map(bool, (self.url, self.paste_text, self.topic_description))) != 1:
            raise ValueError("Provide exactly one of: url, paste_text, topic_description")
        return self


class Flashcard(BaseModel):
    front: str = Field(min_length=1)
    back: str = Field(min_length=1)


class QuizQuestion(BaseModel):
    question: str
    options: List[str] = Field(min_length=4, max_length=4)
    answer_index: int = Field(ge=0, le=3)  # index into options
    explanation: str = ""    # why the answer is right; empty for quizzes made before this existed


class QuizDraft(BaseModel):
    """What the model writes. It names the right answer in words: asked for a position instead,
    it sometimes points at the wrong one and the student is taught an error."""
    question: str = Field(min_length=1)
    explanation: str = ""
    correct: str = Field(min_length=1)
    wrong: List[str] = Field(min_length=3, max_length=3)

    @model_validator(mode="after")
    def options_differ(self) -> "QuizDraft":
        if len({o.strip().lower() for o in (self.correct, *self.wrong)}) != 4:
            raise ValueError("options must be different")
        return self

    def shuffled(self) -> QuizQuestion:
        options = [self.correct, *self.wrong]
        random.shuffle(options)
        return QuizQuestion(
            question=self.question,
            options=options,
            answer_index=options.index(self.correct),
            explanation=self.explanation,
        )


class SessionResult(BaseModel):
    session_id: str
    source_title: str
    tutoring_type: TutoringType
    session_type: SessionType = "url"
    sources: Optional[List[str]] = None
    notes: str               # markdown string
    flashcards: List[Flashcard]
    quiz: List[QuizQuestion]
    errors: Optional[dict] = None  # per-section errors e.g. {"flashcards": "...", "quiz": "..."}
    chat_intro: str = ""
