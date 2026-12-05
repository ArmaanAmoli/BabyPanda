import {ReasoningEffort} from '@baby-panda/types';

export interface Settings {
	reasoningEffort?: ReasoningEffort;
}

export function executeCommand(command: string): Settings {
	const parts = command.split(' ');
	const cmd = parts.at(0)?.substring(1);
	const args = parts.slice(1);

	switch (cmd) {
		case 'efforts': {
			if (
				args.length !== 1 ||
				!Object.values(ReasoningEffort).includes(args[0] as ReasoningEffort)
			) {
				throw new Error('effort must be one of: none, low, medium, high');
			}
			return {reasoningEffort: args[0] as ReasoningEffort};
		}
		default: {
			throw new Error(`command ${cmd} do not exit`);
		}
	}

	return {};
}
