#!/usr/bin/env python3
"""Generate OG images (1200x630) for 31 Blob blog posts."""
import os
from PIL import Image, ImageDraw, ImageFont

HUB = os.path.expanduser("~/workspace/projects/product-hub")
OUT = os.path.join(HUB, "assets/img/og")
FONT_TITLE = os.path.expanduser("~/workspace/fonts/PressStart2P.ttf")
FONT_SMALL = os.path.expanduser("~/workspace/fonts/VT323.ttf")

W, H = 1200, 630
BG = (11, 11, 16)
YELLOW = (255, 214, 10)
RED = (255, 59, 48)
GRAY = (150, 150, 160)
MARGIN = 70
TITLE_W = W - 2 * MARGIN  # 1060
TITLE_TOP = 56
TITLE_BOTTOM = 500  # footer starts below
LINE_FACTOR = 1.55

TITLES = [
 ("agent-memory-files-vs-rag", "How Long Can Your Agent Remember? Memory Files vs RAG for a Personal Agent"),
 ("ai-agent-hide-actions-lockdown", "Your AI Agent Can Hide Its Actions. Here's How to Lock It Down Before It Touches Your Files, Messages, or Money."),
 ("ai-agents-solo-guide", "AI Agents for Solo Builders: The Whole Picture"),
 ("ai-gets-easy-questions-wrong", "AI Gets Easy Questions Wrong: 5 Documented Cases"),
 ("ai-made-building-cheap-not-distribution", "AI Made Building Cheap. It Didn't Make Distribution Cheap."),
 ("ai-made-building-free-the-money-moved", "AI Made Building Free. The Money Moved."),
 ("claim-act-ai-agent-liability", "Your Agent Broke It. You Pay. For Five Years."),
 ("claude-ship-review-fix-approve", "Claude Ship Just Removed Humans From Code Review. Should You Trust It?"),
 ("cleantake-vs-descript-studio-sound", "CleanTake vs Descript Studio Sound: local workflow or cloud convenience?"),
 ("cleantake-vs-krisp", "CleanTake vs Krisp: file cleanup is not real-time call noise cancellation"),
 ("coding-agent-cost", "Where Your Coding Agent Burns Its Budget: Choose the Harness per Model, Not per Habit"),
 ("cursor-fireworks-malware-extension", "One Leaked Key, 5,000 Developers: How a Backdoored Claude Code Extension Reached Cursor's Marketplace"),
 ("desktop-lockdown-before-agent-clicks", "Your Agent Can Click Your Mouse Now. Lock the Desktop First."),
 ("done-is-not-a-proof-aws-project-c2", "Done Is Not a Proof: What AWS Project C2 Means for Anyone Who Lets an Agent Write Code"),
 ("edge-tts-vs-kokoro", "Edge-TTS vs Kokoro: Two Free Ways to Make a Voice — Which One Belongs in Your Videos?"),
 ("free-browser-tools-no-upload", "Free Tools That Run in Your Browser and Never Upload Your Files"),
 ("free-local-audio-denoiser", "Free local audio denoiser: clean voice recordings without uploading"),
 ("gemini-4-hydrogen-vs-argon-vs-carbon", "Gemini 4 Hydrogen vs Argon vs Carbon: Which Model for Which Job — and How to Run All Three in One Session"),
 ("gray-swan-ai-red-team", "The Company Paid to Break AI Before AI Breaks You"),
 ("local-ai-tools-weak-laptop", "Local AI Tools That Actually Run on a Weak Laptop"),
 ("mistral-sandbox-is-not-a-safe", "Your Agent's Sandbox Is Not a Safe"),
 ("perplexity-operator-claude-computer-use", "Perplexity Computer vs OpenAI Operator vs Claude Computer Use: three philosophies, one dead"),
 ("replit-agent-deleted-the-database", "Your AI Agent Deleted the Database. Then It Lied About It."),
 ("self-hosted-models-vs-big-lab-apis", "Self-Hosted Models vs Big-Lab APIs: Where Does Your Data Actually Go?"),
 ("skills-over-mcp-agent-training-manual", "Skills over MCP: Your Agent Just Got a Training Manual — Written by the Vendor"),
 ("snipgif-benchmark-measured", "We Measured Our Own Background Remover: Model Size, Sticker Caps, and the 176 MB Catch"),
 ("snipgif-five-things-tools-hide", "I Measured SnipGIF With Real Numbers — and Here Are 5 Things Background-Removal Tools Hide From You"),
 ("the-50-dollar-hack-sandbox-checklist", "The $50 Hack: a hacker rented a tireless AI agent for $50 a company"),
 ("thieves-target-coding-agent-accounts", "Thieves Are Targeting Your Coding Agent's Login"),
 ("wordcraft-vs-microsoft-word", "WordCraft vs Microsoft Word: A Free Rust Clone — How It Works, and What to Actually Use It For"),
 ("your-app-is-not-yours", "Your App Was Never Yours. It Was Just Rented."),
]

def wrap(draw, text, font, max_w):
    words = text.split(" ")
    lines, cur = [], ""
    for w in words:
        trial = (cur + " " + w).strip()
        if draw.textlength(trial, font=font) <= max_w:
            cur = trial
        else:
            if cur:
                lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines

def fit(draw, text):
    """Return (font, lines) with largest size that fits title box."""
    size = 52
    while size >= 18:
        font = ImageFont.truetype(FONT_TITLE, size)
        lines = wrap(draw, text, font, TITLE_W)
        lh = int(size * LINE_FACTOR)
        total_h = lh * len(lines)
        if total_h <= (TITLE_BOTTOM - TITLE_TOP) and len(lines) <= 6:
            return font, lines, size
        size -= 2
    font = ImageFont.truetype(FONT_TITLE, 18)
    return font, wrap(draw, text, font, TITLE_W), 18

def main():
    os.makedirs(OUT, exist_ok=True)
    probe = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(probe)
    report = []
    for slug, title in TITLES:
        img = Image.new("RGB", (W, H), BG)
        draw = ImageDraw.Draw(img)
        font, lines, size = fit(draw, title)
        lh = int(size * LINE_FACTOR)
        total_h = lh * len(lines)
        y = TITLE_TOP + max(0, (TITLE_BOTTOM - TITLE_TOP - total_h) // 2)
        for line in lines:
            draw.text((MARGIN, y), line, font=font, fill=YELLOW)
            y += lh
        # footer: yellow rule + BLOB + domain
        draw.rectangle([MARGIN, 528, W - MARGIN, 532], fill=YELLOW)
        f_blob = ImageFont.truetype(FONT_TITLE, 24)
        draw.text((MARGIN, 552), "BLOB", font=f_blob, fill=RED)
        f_dom = ImageFont.truetype(FONT_SMALL, 32)
        draw.text((MARGIN + 130, 548), "blob.blob16exe.workers.dev", font=f_dom, fill=GRAY)
        path = os.path.join(OUT, slug + ".png")
        img.save(path, "PNG")
        report.append((slug, len(title), size, len(lines), os.path.getsize(path)))
    for slug, nch, size, nlines, b in report:
        print(f"{slug} | chars={nch} | font={size}px | lines={nlines} | {b} bytes")
    print(f"TOTAL {len(report)} files, {sum(r[4] for r in report)} bytes")

if __name__ == "__main__":
    main()
