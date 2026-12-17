import { describe, expect, test } from 'bun:test';
import { ShellCallSchema } from '@baby-panda/types';
import { baseTools } from './tools';

const shellTool = baseTools.find((tool) => tool.function.name === 'shell')!;
const parameters = shellTool.function.parameters as {
  properties: Record<string, { description?: string; default?: unknown }>;
  required?: string[];
};

describe('shell tool schema', () => {
  test('the process id is optional, so a call without it starts a new command', () => {
    // The command is the only thing a call has to carry. A model that
    // wants a new process leaves the process id out; one that wants to
    // talk to a running process names it.
    expect(parameters.required).toEqual(['command']);
    expect(parameters.properties['processId']).toBeDefined();
  });

  test('the process id is named after the process it points at', () => {
    // `id` read as the id of the command being started, and a model then
    // filled it in with a made-up value instead of leaving it out.
    expect(parameters.properties['id']).toBeUndefined();
    expect(parameters.properties['processId']?.description).toContain('Leave this out');
  });

  test('the schema and the validator agree on the two modes', () => {
    // The model-facing schema and the zod schema the executor validates
    // against have to name the same argument, or a call the model was
    // told to make is rejected before it reaches the tool.
    expect(ShellCallSchema.safeParse({ command: 'bun run dev', isAsync: true }).success).toBe(true);
    expect(ShellCallSchema.safeParse({ command: 'ls', processId: 'abc' }).success).toBe(true);
    // An empty id is not a process id.
    expect(ShellCallSchema.safeParse({ command: 'ls', processId: '' }).success).toBe(false);
  });

  test('the timeout carries no default', () => {
    // The provider copies a JSON Schema default into the arguments of every
    // call, so a default here puts a timeout on every background command and
    // stops it after 120 seconds. The default belongs to the schema the
    // executor validates against.
    const timeout = parameters.properties['timeout'];
    expect(timeout?.default).toBeUndefined();
    expect(timeout?.description).toBeDefined();
  });

  test('a command without a timeout still gets the default one', () => {
    expect(ShellCallSchema.parse({ command: 'ls' }).timeout).toBe(120000);
  });
});
