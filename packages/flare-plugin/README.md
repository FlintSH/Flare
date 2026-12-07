# flare-plugin

Types for [Flare](https://github.com/FlintSH/Flare) plugins, and a command that runs their tests on your machine.

It isn't on npm yet. Build it in a checkout of the Flare version your server runs, then install it from that folder:

```sh
cd ~/Flare && pnpm install && pnpm build:plugin-package
cd ~/my-plugins && npm install --save-dev ~/Flare/packages/flare-plugin/dist
npx --no flare-plugin test sort-screenshots.ts
```

`--no` keeps npx from downloading a package of that name from npm when this one isn't installed: Flare doesn't publish one there.

```
Sort screenshots 1.0.0

  ✓ Moves a screenshot
  ✓ Uses the folder you set
  ✓ Leaves other files alone

Tests: all 3 passed
```

`flare-plugin test` reads the plugin the way Flare does, then runs its `tests` the way **Run tests** does: in the same QuickJS sandbox, with requests answered by the status a case names and nothing sent, kept or changed. A failed case shows what it got and the plugin's log. A problem Flare would refuse the plugin for is printed with its line, such as `tag-documents.ts:7:3: permissions.0: Invalid option: …`. It exits with 0 when every test passed, 1 when one failed or the plugin has a problem, and 2 when it can't read the file or doesn't know the command.

`--json` prints the results as Flare's API answers them, with the plugin's `id`, `name` and `version`.

Check plugins with this `tsconfig.json` beside them. Without `target`, TypeScript checks against ES5; without `module`, it can't find the package.

```json
{
  "compilerOptions": {
    "target": "es2022",
    "module": "nodenext",
    "strict": true
  }
}
```

The package's version is the Flare version its types and checks match. A plugin that needs a newer Flare (`requires.flare`) is refused, as it would be there. It needs Node.js 22.13 or later.

The handbook has the full reference: [Write a plugin](https://flintsh.github.io/Flare/admin/write-plugins.html).
