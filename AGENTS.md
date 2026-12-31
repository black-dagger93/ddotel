# Safety
- Never commit secrets, or print them in logs or output.
- Do not add a new dependency without asking.
- Do not commit, push, merge or deploy unless I ask.

# Before changing code
- For a large or high-risk change (architecture, several modules, payments, auth, data migration), propose a plan first and wait for my approval.
- Before modifying or deleting existing logic, check why it was written that way with `git log -L` or `git blame`.
- If a change would reverse an earlier decision, tell me first. Do not just change it.
- Follow the conventions already used in the surrounding code.

# Testing
- For new behavior or a bug fix, write the tests first:
  1. Write tests from the acceptance criteria and test scenarios. Do not write implementation code yet.
  2. Run them and confirm they fail for the expected reason.
  3. Show me the tests and wait for my approval.
  4. Write the minimum code to make them pass. Do not change the approved tests without asking.
- Skip this for changes that do not alter behavior, such as docs, renames or formatting.
- Find the project's own test command (README, build files, CI config) and use it. Do not invent one.
- Run the relevant tests after a change. If you could not run them, say so.
- Never weaken, skip or delete a test just to make it pass.

# Commit messages
- Title: `type(scope): what changed`, e.g. `fix(payment): correct refund rounding`
- Small change: one or two lines explaining why.
- Large or high-risk change (as defined above): the body must include
  - Problem: why the change is needed
  - Approach: the core idea, not a list of files
  - Rejected alternatives: and why they were rejected
  - Caution: what must not be casually changed later
  - Testing: only what was actually run
- If you do not know the reason for a change, ask me. Do not guess.
- Split large changes into small commits, each doing one thing.

# Code comments
- Comment any counterintuitive code, explaining why it is written that way, not what it does.

# Code review
- Also review the commit messages of the commits under review (`git log <base>..HEAD`), checking both:
  - Format: follows the commit message rules above.
  - Content: matches the actual diff. Flag claims the diff does not support, and significant changes the message leaves out.
- Report problems only. Do not amend or rewrite commits unless I ask.
