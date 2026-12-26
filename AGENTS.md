# For AI agents

This repository holds one skill, `see-it-run`. It turns one function into an interactive circuit: a single offline HTML page.

If a user gave you this repository's address and asked you to use it on a function:

1. Get the **whole** folder `skills/see-it-run/`, not only `SKILL.md`. It holds the build scripts, the page template and the examples. For example, clone this repository into a temporary folder, outside the user's project.
2. Read `skills/see-it-run/SKILL.md` and follow it. `$SKILL` in that file means the folder that contains it.
3. You must be able to run commands, with Python 3.8+ and Node 22.13+. There is nothing to install. If you cannot run commands, tell the user. Do not write a page by hand instead, because it would not be checked against the real code.
4. Do not change the user's code.
