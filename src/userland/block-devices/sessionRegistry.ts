// One registry per desktop host module instance. The kernel session owner
// passes this same object to installSessionBlockRegistry and UDisks.
import { BlockRegistry } from './blockRegistry';
export const sessionBlockRegistry = new BlockRegistry();
