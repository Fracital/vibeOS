# vibeOS sample file for upstream Mousepad (wasm/xfce/mousepad-wasm)
import sys


def count_words(text):
    """Return the number of words in text."""
    return len(text.split())


if __name__ == "__main__":
    greeting = "Hello from Mousepad"
    print(f"{greeting}: {count_words(greeting)} words", file=sys.stdout)
