import { test, expect, Page } from '@playwright/test';

/**
 * UI regressions with a mocked API — no backend or AI key needed.
 *
 *   NEXT_PUBLIC_API_URL=http://localhost:8101 npm run build && npx next start -p 3101
 *   PLAYWRIGHT_BASE_URL=http://localhost:3101 npx playwright test tests/ui.spec.ts
 */

const SESSION = {
  status: 'complete',
  session_id: 'abc',
  source_title: 'Photosynthesis Basics',
  tutoring_type: 'micro_learning',
  session_type: 'paste',
  sources: [],
  notes: '## Overview\n\n- **Chloroplasts** capture light\n- The Calvin cycle fixes carbon',
  flashcards: [{ front: 'Where is **light** captured?', back: 'In the **chloroplasts**' }],
  quiz: [
    { question: 'What fixes carbon?', options: ['Calvin cycle', 'Osmosis', 'Glycolysis', 'Diffusion'], answer_index: 0, explanation: 'It runs in the stroma.' },
  ],
  chat_intro: 'Ask me anything.',
  was_truncated: false,
};

const mockSession = (page: Page) =>
  page.route('**/sessions/abc', (r) => r.fulfill({ json: SESSION }));

test('pasted text is submitted and opens the session', async ({ page }) => {
  await mockSession(page);
  let body: Record<string, unknown> = {};
  await page.route('**/sessions', (r) => {
    body = r.request().postDataJSON();
    return r.fulfill({ json: { session_id: 'abc', delete_token: 'tok' } });
  });
  const text = 'Photosynthesis converts light energy into chemical energy in plants.';

  await page.goto('/create');
  await expect(page.getByText(/to continue: choose how you want to learn/i)).toBeVisible();
  await page.getByText('Micro Learning').click();
  await page.getByRole('button', { name: 'Paste text' }).click();
  await page.getByLabel('Paste your text').fill(text);
  await page.getByRole('button', { name: /generate my study session/i }).click();

  await expect(page).toHaveURL(/\/study\/abc/);
  await expect(page).toHaveTitle(/Photosynthesis Basics/);
  expect(body.paste_text).toBe(text);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('delete_token:abc')!))).toBe('tok');
});

test('a failed topic submission keeps the input and shows the cause', async ({ page }) => {
  await page.route('**/sessions', (r) => r.fulfill({ status: 429, json: { detail: 'Server is at capacity.' } }));

  await page.goto('/create');
  await page.getByText('Advanced').click();
  await page.getByRole('button', { name: 'Topic' }).click();
  const topic = page.getByLabel(/what do you want to learn about/i);
  await topic.fill('How volcanoes form over time');
  const submit = page.getByRole('button', { name: /generate my study session/i });
  await submit.click();

  await expect(page.getByText('Server is at capacity.')).toBeVisible();
  await expect(topic).toHaveValue('How volcanoes form over time');

  await page.route('**/sessions', (r) => r.abort());
  await submit.click();
  await expect(page.getByText("We couldn't reach the server")).toBeVisible();
  await expect(topic).toHaveValue('How volcanoes form over time');
});

test('"Try again" after a failed session restores the form', async ({ page }) => {
  await page.route('**/sessions', (r) => r.fulfill({ json: { session_id: 'bad' } }));
  await page.route('**/sessions/bad', (r) =>
    r.fulfill({ json: { status: 'failed', error_kind: 'paywall', error_message: '' } }));

  await page.goto('/create');
  await page.getByText('Advanced').click();
  await page.getByLabel(/web page link/i).fill('example.com/story');
  await page.getByRole('button', { name: /generate my study session/i }).click();
  await page.getByRole('button', { name: 'Try again' }).click();

  await expect(page.getByLabel(/web page link/i)).toHaveValue('example.com/story');
  await expect(page.getByRole('radio', { name: /advanced/i })).toBeChecked();
  await expect(page.getByText(/paywalled/i)).toBeVisible();
});

test('flashcards flip from the keyboard and hide the inactive face', async ({ page }) => {
  await mockSession(page);
  await page.goto('/study/abc');
  await page.getByRole('button', { name: 'Flashcards' }).first().click();

  const card = page.getByRole('button', { name: /where is light captured/i });
  await expect(card).toHaveAttribute('aria-expanded', 'false');
  await expect(card).not.toHaveAccessibleName(/chloroplasts/i);
  await card.focus();
  await page.keyboard.press('Enter');
  await expect(card).toHaveAttribute('aria-expanded', 'true');
  await expect(card).toHaveAccessibleName(/chloroplasts/i);
  await expect(page.getByText('**')).toHaveCount(0);
});

test('quiz shows the explanation after answering', async ({ page }) => {
  await mockSession(page);
  await page.goto('/study/abc');
  await page.getByRole('button', { name: 'Quiz' }).first().click();
  await page.getByRole('button', { name: 'Osmosis' }).click();
  await expect(page.getByText('Not quite.')).toBeVisible();
  await expect(page.getByText('It runs in the stroma.')).toBeVisible();
});

test.describe('removing a session', () => {
  /** Opens a session, then the home page; records the token of every DELETE and answers with `status`. */
  async function setup(page: Page, token: string | null, status = 204) {
    const deletes: (string | undefined)[] = [];
    await page.route('**/sessions/abc', (r) => {
      if (r.request().method() !== 'DELETE') return r.fulfill({ json: SESSION });
      deletes.push(r.request().headers()['x-delete-token']);
      return r.fulfill({ status });
    });
    await page.goto('/study/abc');
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
    if (token) await page.evaluate((t) => localStorage.setItem('delete_token:abc', JSON.stringify(t)), token);
    await page.goto('/');
    await page.getByRole('button', { name: 'Delete Photosynthesis Basics' }).click();
    expect(deletes).toEqual([]); // the first press only asks
    return deletes;
  }
  const localKeys = (page: Page) =>
    page.evaluate(() => Object.keys(localStorage).filter((k) => k.endsWith(':abc')));

  test('with a token deletes it from the server and this device', async ({ page }) => {
    const deletes = await setup(page, 'tok');
    await page.getByRole('button', { name: /^yes, delete/i }).click();
    await expect(page.getByText('Your sessions')).toHaveCount(0);
    expect(deletes).toEqual(['tok']);
    expect(await localKeys(page)).toEqual([]);
  });

  test('without a token only removes it from this device', async ({ page }) => {
    const deletes = await setup(page, null);
    await page.getByRole('button', { name: /^remove from this device/i }).click();
    await expect(page.getByText('Your sessions')).toHaveCount(0);
    expect(deletes).toEqual([]);
    expect(await localKeys(page)).toEqual([]);
  });

  test('keeps the entry and says why while it is still generating', async ({ page }) => {
    await setup(page, 'tok', 409);
    await page.getByRole('button', { name: /^yes, delete/i }).click();
    await expect(page.getByText(/still being created/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Delete Photosynthesis Basics' })).toBeVisible();
    expect(await localKeys(page)).toContain('delete_token:abc');
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 667 } });

  test('tutor input and Send are not covered by anything', async ({ page }) => {
    await mockSession(page);
    await page.goto('/study/abc');
    await page.getByRole('button', { name: 'Tutor' }).last().click();
    const input = page.getByLabel('Message your tutor');
    await input.fill('quiz me');

    for (const el of [input, page.getByRole('button', { name: 'Send', exact: true })]) {
      const onTop = await el.evaluate((node) => {
        const r = node.getBoundingClientRect();
        // Bottom edge, where the tab bar would overlap
        return document.elementFromPoint(r.left + r.width / 2, r.bottom - 3) === node;
      });
      expect(onTop).toBe(true);
    }
  });
});

test("AI output never loads remote images", async ({ page }) => {
  const leaked: string[] = [];
  page.on("request", (r) => { if (r.url().includes("evil.test")) leaked.push(r.url()); });
  await page.route("**/sessions/img1", (r) => r.fulfill({
    json: {
      status: "complete", session_id: "img1", source_title: "T", tutoring_type: "advanced", session_type: "paste",
      notes: "Before ![x](https://evil.test/?d=secret) after", flashcards: [], quiz: [], chat_intro: "Hi", was_truncated: false,
    },
  }));
  await page.goto("/study/img1");
  await expect(page.getByText(/Before/)).toBeVisible();
  await expect(page.locator("article img")).toHaveCount(0);
  expect(leaked).toEqual([]);
});

const LONG = {
  status: "complete", session_id: "long1", source_title: "Long", tutoring_type: "advanced", session_type: "paste",
  notes: "# First heading\n\nScaled by $\\sqrt{d_k}$. It costs $5 and $10 today.\n\nRent is $40 \\times 1500 = 60{,}000$ here.\n\n" + "Paragraph of text.\n\n".repeat(150),
  flashcards: [], chat_intro: "Hi", was_truncated: true,
  quiz: [1, 2, 3].map((n) => ({ question: `Question ${n}?`, options: ["a", "b", "c", "d"], answer_index: 0, explanation: "" })),
};

test("notes open at the top, with equations rendered and money left alone", async ({ page }) => {
  await page.route("**/sessions/long1", (r) => r.fulfill({ json: LONG }));
  await page.goto("/study/long1");
  await expect(page.getByRole("heading", { name: "First heading" })).toBeInViewport();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.locator("article .katex")).toHaveCount(2);
  await expect(page.getByText("It costs $5 and $10 today.")).toBeVisible();
  await expect(page.getByText("Only the first part was used.")).toBeVisible();
});

test("quiz progress survives switching tabs and leaving", async ({ page }) => {
  await page.route("**/sessions/long1", (r) => r.fulfill({ json: LONG }));
  await page.goto("/study/long1");
  const quizTab = page.getByRole("navigation", { name: "Study sections" }).getByRole("button", { name: "Quiz" });
  await quizTab.click();
  await page.getByRole("button", { name: "a", exact: true }).click();
  await page.getByRole("button", { name: /next question/i }).click();
  await expect(page.getByText("Question 2 of 3")).toBeVisible();
  await page.goto("/");
  await page.getByRole("link", { name: /long/i }).click();
  await quizTab.click();
  await expect(page.getByText("Question 2 of 3")).toBeVisible();
});

test("a learning style card on the home page opens the form with it chosen", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: /plain & simple/i }).click();
  await expect(page.getByRole("radio", { name: /plain & simple/i })).toBeChecked();
});

test("missed questions can be practised alone and are all sent to the tutor", async ({ page }) => {
  await page.route("**/sessions/long1", (r) => r.fulfill({ json: { ...LONG, quiz: [1, 2, 3, 4, 5].map((n) => ({ ...LONG.quiz[0], question: `Question ${n}?` })) } }));
  let sent = "";
  await page.route("**/tutor/long1/stream", (r) => {
    sent = r.request().postDataJSON().message;
    return r.fulfill({ contentType: "text/event-stream", body: 'event: token\ndata: {"token": "Pick:\\nA) one\\nB) two"}\n\nevent: done\ndata: {}\n\n' });
  });
  await page.goto("/study/long1");
  await page.getByRole("navigation", { name: "Study sections" }).getByRole("button", { name: "Quiz" }).click();
  for (const pick of ["a", "b", "b", "b", "b"]) {
    await page.getByRole("button", { name: pick, exact: true }).click();
    await page.getByRole("button", { name: /next question|see results/i }).click();
  }
  await expect(page.getByText("You scored 1 / 5")).toBeVisible();
  await page.getByRole("button", { name: "Practise the 4 I missed" }).click();
  await expect(page.getByText("Practising: 4 left to answer")).toBeVisible();
  await expect(page.getByText("Question 2?")).toBeVisible();
  for (const pick of ["a", "a", "a", "b"]) {
    await page.getByRole("button", { name: pick, exact: true }).click();
    await page.getByRole("button", { name: /next question|see results/i }).click();
  }
  await page.getByRole("button", { name: "Go over it with the tutor" }).click();
  await expect(page.getByText("B) two")).toBeVisible();
  expect(sent).toContain("scored 1 out of 5");
  expect(sent).toContain("still get 1 wrong");
  for (const n of [2, 3, 4, 5]) expect(sent).toContain(`Question ${n}?`);
  await expect(page.locator('[data-role="assistant"] br')).toHaveCount(2);
});

test("a double Enter on Delete does not delete, and answering moves focus to Next", async ({ page }) => {
  await page.route("**/sessions/long1", (r) => r.fulfill({ json: LONG }));
  await page.goto("/study/long1");
  await page.getByRole("navigation", { name: "Study sections" }).getByRole("button", { name: "Quiz" }).click();
  await page.getByRole("button", { name: "a", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /next question/i })).toBeFocused();
  await page.goto("/");
  await page.getByRole("button", { name: "Delete Long" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Keep" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("link", { name: /long/i })).toBeVisible();
});

test("numbered text on a card keeps its first number", async ({ page }) => {
  await page.route("**/sessions/long1", (r) => r.fulfill({ json: { ...LONG, flashcards: [{ front: "Steps?", back: "1) Ask 2) Wait" }] } }));
  await page.goto("/study/long1");
  await page.getByRole("navigation", { name: "Study sections" }).getByRole("button", { name: "Flashcards" }).click();
  await expect(page.locator(".flashcard-back")).toContainText("1) Ask 2) Wait");
});

test("at 200% zoom the tutor's typing box is on screen without scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 400 });
  await page.route("**/sessions/long1", (r) => r.fulfill({ json: LONG }));
  await page.goto("/study/long1");
  await page.getByRole("navigation", { name: "Study sections" }).getByRole("button", { name: "Tutor" }).click();
  await expect(page.getByPlaceholder(/ask your tutor/i)).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("log").first()).toBeInViewport({ ratio: 1 });
});

test("scrolling a tutor reply while it streams is not undone", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await page.route("**/sessions/long1", (r) => r.fulfill({ json: LONG }));
  await page.addInitScript(() => {
    const real = window.fetch;
    window.fetch = async (url, init) => {
      if (!String(url).includes("/tutor/")) return real(url, init);
      const enc = new TextEncoder();
      return new Response(new ReadableStream({
        async start(c) {
          for (let i = 0; i < 60; i++) {
            c.enqueue(enc.encode(`event: token\ndata: {"token": "Line ${i} of the reply.\\n\\n"}\n\n`));
            await new Promise((done) => setTimeout(done, 40));
          }
          c.close();
        },
      }));
    };
  });
  await page.goto("/study/long1");
  await page.getByRole("navigation", { name: "Study sections" }).getByRole("button", { name: "Tutor" }).click();
  await page.getByPlaceholder(/ask your tutor/i).fill("Explain");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Line 25 of")).toBeAttached();
  const log = page.getByRole("log").first();
  await log.hover();
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(400);
  const before = await log.evaluate((e) => e.scrollTop);
  expect(before).toBeGreaterThan(200);
  await expect(page.getByText("Line 45 of")).toBeAttached();
  expect(await log.evaluate((e) => e.scrollTop)).toBe(before);
});
