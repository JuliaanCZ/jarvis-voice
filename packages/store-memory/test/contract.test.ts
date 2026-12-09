import { describePurgeContract } from '../../core/test/purge-contract.js';
import { describeStoreContract } from '../../core/test/store-contract.js';
import { createMemoryStore } from '../src/index.js';

const open = async () => createMemoryStore('jv-demodemodemodemodemodemode');

describeStoreContract('memoria', open);
describePurgeContract('memoria', open);
