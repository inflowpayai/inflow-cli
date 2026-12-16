import { type Cli, z } from 'incur';

const optionSchema = z.object({
  required: z.array(z.string()).default([]),
  properties: z.record(z.string(), z.object({ default: z.unknown().optional() })),
});

const manifestSchema = z.object({
  commands: z.array(
    z.object({
      name: z.string(),
      schema: z.object({ options: optionSchema.optional() }).optional(),
    }),
  ),
});

async function capture(cli: Pick<Cli.Cli, 'serve'>, argv: string[]): Promise<string> {
  let text = '';
  await cli.serve(argv, {
    stdout: (chunk) => {
      text += chunk;
    },
  });
  return text;
}

export async function renderFullManifest(cli: Pick<Cli.Cli, 'serve' | 'name'>, argv: string[]): Promise<string> {
  const markdown = await capture(cli, argv);
  if (!markdown.startsWith('# ')) return markdown;

  // Incur's Markdown omits option requirements. Its JSON manifest uses input schemas, including defaults.
  const raw = await capture(cli, ['--llms-full', '--format', 'json']);
  const { commands } = manifestSchema.parse(JSON.parse(raw));
  const options = new Map(commands.map((command) => [cli.name + ' ' + command.name, command.schema?.options]));
  let current: z.infer<typeof optionSchema> | undefined;
  return markdown
    .split('\n')
    .map((line) => {
      const title = /^#+ (.+)$/.exec(line)?.[1];
      if (title !== undefined && title.startsWith(cli.name + ' ')) current = options.get(title);
      if (!current) return line;
      if (line === '| Flag | Type | Default | Description |')
        return '| Flag | Type | Required | Default | Description |';
      if (line === '|------|------|---------|-------------|')
        return '|------|------|----------|---------|-------------|';
      const row = /^\| `--([^`]+)` \| (`[^`]+`) \| (.*?) \| (.*)$/.exec(line);
      const key = row?.[1];
      if (!row || !key || !Object.hasOwn(current.properties, key)) return line;
      const flag = key.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase());
      const required = current.required.includes(key) ? 'yes' : 'no';
      const fallback = current.properties[key]?.default;
      const value = row[3] || (fallback === undefined ? '' : '`' + JSON.stringify(fallback) + '`');
      return `| \`--${flag}\` | ${row[2]} | ${required} | ${value} | ${row[4]}`;
    })
    .join('\n');
}
