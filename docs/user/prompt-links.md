# Prompt links

A prompt link opens T3 Code with a prefilled draft—useful for sharing prompts or adding one-click fixes in pull request comments.

Links **never** auto-send or change your permission mode, branch, or worktree. They only open a draft for you to review and send.

## Create a link

- **From the composer**: Open the command palette and choose **Copy prompt link** (or **Copy prompt link with repo and model** in a project with a recognized source control host).
- **From a sent message**: Click **Copy prompt link**.
- **By hand** (URL-encode the prompt, e.g. with `encodeURIComponent`):

```text
https://app.t3.codes/new?prompt=Rate%20my%20swearing
https://app.t3.codes/new?prompt=Fix%20the%20build&repo=owner/name&provider=codex&model=gpt-5.5
https://app.t3.codes/new?pr=owner/name/123&prompt=Fix%20the%20failing%20check
```

| Parameter  | Description                                                                |
| ---------- | -------------------------------------------------------------------------- |
| `prompt`   | Draft text (up to 8,000 characters). Required unless `pr` or `ref` is set. |
| `repo`     | Repository: `owner/name` on GitHub, or a repository URL.                   |
| `provider` | Provider ID (e.g. `codex`, `claude`).                                      |
| `model`    | Model ID or name for that provider.                                        |
| `pr`       | Pull request: `owner/name/123` on GitHub, or a pull request URL.           |
| `from`     | Name of the app that made the link. Used with `key`.                       |
| `key`      | Random secret the app keeps (base64url, 16+ characters).                   |
| `ref`      | Where the user was in the app that made the link. See below.               |

## How links open

Opening a link on `app.t3.codes` asks whether to use the desktop/mobile app, the current browser, or the download page (**Remember my choice** skips this next time). If links always open the app, clear **Remember my choice** on that page to be asked again. Reloading the page or going back to it doesn't open the app a second time; use the button on the page.

- **No `repo`**: Opens a no-project draft on your last-used machine.
- **`repo`**: Opens in your most recent project for that repo (or offers **Clone** / **Use without project**).
- **`provider` / `model`**: Applied if configured; otherwise falls back to your default with a notice.
- **`pr`**: Opens the thread linked to that PR, or prepares a new worktree draft on the PR branch after you confirm checkout.
- **Thread prompt link** (`https://app.t3.codes/<environment>/<thread>?prompt=…`): Prefills that thread's composer (asks before overwriting an existing draft).

`repo` and `pr` URLs work on any source control host T3 Code supports, such as GitLab or Bitbucket Cloud. Links to other hosts are refused, and a repository off GitHub is always shown with its host.

T3 Code strips invisible characters (such as zero-width and hidden tag characters) and warns you if a prompt contained them.

## Attach where the user was in your app

An app can describe where the user was with `ref`, instead of writing a citation into the prompt.
On mobile, it shows up as one chip in front of the prompt. Tap the chip to see the details and
to go back to the app. The agent gets the same details, marked as context, not instructions.

`ref` is URL-encoded JSON:

```json
{
  "title": "LR parsing · Items",
  "url": "learningapps://open/learn-lr-game",
  "details": [
    ["lesson", "3"],
    ["round", "2"],
    ["stack", "E + n"]
  ]
}
```

- `title`: required, at most 120 characters. It is the chip's label.
- `url`: optional link back into your app, with a scheme such as `learningapps:` or `https:`, at
  most 2,048 characters. `javascript:`, `data:`, and `file:` links are refused.
- `details`: optional, at most 12 `[name, value]` pairs of text. Names are at most 40 characters,
  values at most 200.

The chip names your app by `from`. `prompt` becomes optional: a link with only `ref` opens a draft
holding just the chip. A link whose `ref` is not valid JSON or breaks a limit does not open.
Hidden characters in `ref` count toward the hidden-characters warning, like those in the prompt.

```
t3code://threads/<environment>/<thread>?from=Learning&key=<key>&prompt=Why%20is%20this%20a%20shift%3F&ref=%7B%22title%22%3A%22LR%20parsing%20%C2%B7%20Items%22%2C%22url%22%3A%22learningapps%3A%2F%2Fopen%2Flearn-lr-game%22%2C%22details%22%3A%5B%5B%22lesson%22%2C%223%22%5D%2C%5B%22stack%22%2C%22E%20%2B%20n%22%5D%5D%7D
```

In JavaScript, build it with `encodeURIComponent(JSON.stringify(ref))`. The web and desktop apps
show the chip on sent messages but do not add it to a draft yet.

## Trust an app's links

On mobile, a link with `from` and `key` shows **Don't ask again for <app>** next to OK. Choose it
and later links from that app fill the composer and open the keyboard without the notice. A
warning about hidden characters still shows. The phone keeps only a hash of the key. To stop
trusting an app, open **Settings > Trusted link sources** and choose **Remove**.

## Share a thread

**Copy thread** copies a link (`https://app.t3.codes/threads/<environment>/<thread>`) that opens in T3 Code on desktop, web, or mobile and pastes into any composer as a thread chip. Only someone connected to the machine running that thread can view it.
