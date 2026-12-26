# see-it-run

**Turn a function into a circuit, and test it step by step.**

Give your AI coding agent the name of a function. You get one HTML page: it opens with your code, one click turns the code into a circuit, and each click after that runs one step.

![A Java function turns into a circuit and runs step by step](media/demo.gif)

## Use it

**Any AI coding agent that can run commands.** Paste this, with your own function name:

> Read https://github.com/jimezes/see-it-run and use it on my function `checkout`.

**Install it as a skill,** for agents that support [Agent Skills](https://agentskills.io):

```
npx skills add jimezes/see-it-run
```

Then ask for it. In Claude Code, for example: `/see-it-run checkout`

An ordinary chat window that cannot run commands is not enough: the page has to be built and checked on your computer.

## What you can do on the page

- Run the function one step at a time, forwards and backwards. The running box and its lines of code light up together.
- Change the input values, or use the ready examples and random values.
- Decide what other code gives back, or make it fail: "what if the database does not answer?"
- Set breakpoints, see every variable, and see what an edit changed.

**Try it now:** download [checkout.html](skills/see-it-run/examples/checkout.html) and open it in your browser.

## Is it safe?

- The finished page works offline and never contacts your database, your files or any service. That code is replaced by dummy answers.
- While the page is built, your function runs in a sandbox: no connections, no file changes, no other programs, no environment variables. The build tests this protection first and stops if it does not hold.
- The page contains the source code of your function. Think of that before you share it.

## Is it correct?

| Your function | How it is checked |
|---|---|
| Python, JavaScript, TypeScript | The real function and the circuit run on the examples and 200 random inputs. If they differ, no page is built. |
| Java, PHP, Go, C# and others | The AI translates the function to JavaScript, and the circuit is checked against that translation. The original code is **not run**, and the page says so. |

A match means that the circuit behaves like your code. It does not mean that your code is correct.

## Limits

- One function and one run at a time. It does not test several threads or requests together.
- Steps done by a framework are the AI's reading of it, not proof. The page marks them.
- The page has been tested in Chrome.
- It was built and tested with Claude Code. Other agents should work, but have not been tested yet.

## Needs

Python 3.8+ and Node 22.13+, on Linux, macOS or Windows (tested on Linux). No packages to install, and no third-party libraries.

## License

[MIT](LICENSE)
