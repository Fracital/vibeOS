#!/usr/bin/env python3
# Generates rust/crates/vibe-mc-net/data/*.json.gz from PrismarineJS minecraft-data (MIT), so the
# server can translate its 1.12.2 world for Java 1.13+ and Bedrock clients. Run with the path of
# a minecraft-data checkout (tag 3.119.0) and the output directory:
#
#   python3 -I tools/gen_mc_data.py /path/to/minecraft-data data
#
# Each output keeps only what vibe-mc-net reads: the packets it sends and receives with the types
# they reference, 1.12 block state and item to version id tables, the login template and the
# registries. Output is gzip with mtime 0, so the same input gives the same bytes.

import gzip
import json
import os
import struct
import sys

SRC = sys.argv[1]
OUT = sys.argv[2]
DATA = os.path.join(SRC, 'data')


def load(rel):
	with open(os.path.join(DATA, rel)) as f:
		return json.load(f)


PATHS = load('dataPaths.json')
LEGACY = load('pc/common/legacy.json')

JAVA_VERSIONS = ['1.16.5', '1.20.1', '1.20.4', '1.20.6', '1.21.1', '1.21.4', '1.21.11']
BEDROCK_VERSION = '1.26.60'

# packets the server and the test bot use, by state and direction
JAVA_PACKETS = {
	'login': {
		'toClient': ['disconnect', 'success', 'compress'],
		'toServer': ['login_start', 'login_acknowledged'],
	},
	'configuration': {
		'toClient': ['custom_payload', 'disconnect', 'finish_configuration', 'keep_alive', 'registry_data', 'feature_flags', 'select_known_packs'],
		'toServer': ['settings', 'custom_payload', 'finish_configuration', 'keep_alive', 'select_known_packs'],
	},
	'play': {
		'toClient': [
			'login', 'position', 'keep_alive', 'kick_disconnect', 'map_chunk', 'update_light', 'unload_chunk', 'block_change',
			'acknowledge_player_digging', 'chat', 'system_chat', 'player_info', 'player_remove', 'named_entity_spawn', 'spawn_entity',
			'entity_teleport', 'sync_entity_position', 'entity_head_rotation', 'entity_metadata', 'entity_destroy', 'animation',
			'abilities', 'held_item_slot', 'set_held_slot', 'update_time', 'window_items', 'set_slot', 'update_health', 'spawn_position',
			'game_state_change', 'update_view_position', 'world_event', 'transaction', 'custom_payload',
		],
		'toServer': [
			'teleport_confirm', 'keep_alive', 'chat', 'chat_message', 'chat_command', 'chat_command_signed', 'settings', 'client_command',
			'position', 'position_look', 'look', 'flying', 'block_dig', 'block_place', 'held_item_slot', 'set_creative_slot',
			'arm_animation', 'entity_action', 'window_click', 'close_window', 'configuration_acknowledged', 'chunk_batch_received',
			'player_loaded',
		],
	},
}

BEDROCK_PACKETS = [
	'login', 'play_status', 'disconnect', 'resource_packs_info', 'resource_pack_stack', 'resource_pack_client_response', 'text',
	'set_time', 'start_game', 'add_player', 'remove_entity', 'move_player', 'update_block', 'level_event', 'animate',
	'set_entity_data', 'inventory_content', 'inventory_slot', 'mob_equipment', 'player_list', 'level_chunk', 'request_chunk_radius',
	'chunk_radius_update', 'network_chunk_publisher_update', 'set_local_player_as_initialized', 'available_entity_identifiers',
	'biome_definition_list', 'creative_content', 'item_registry', 'player_auth_input', 'inventory_transaction', 'command_request',
	'client_cache_status', 'update_abilities', 'set_player_game_type', 'request_network_settings', 'network_settings',
	'player_action', 'move_entity', 'set_entity_motion', 'emote_list', 'tick_sync', 'serverbound_loading_screen',
]

# names that changed after 1.13, tried when the 1.13 name is missing from a version
BLOCK_RENAMES = {
	'minecraft:grass': 'minecraft:short_grass',
	'minecraft:sign': 'minecraft:oak_sign',
	'minecraft:wall_sign': 'minecraft:oak_wall_sign',
	'minecraft:grass_path': 'minecraft:dirt_path',
}
ITEM_RENAMES = dict(BLOCK_RENAMES, **{
	'minecraft:rose_red': 'minecraft:red_dye',
	'minecraft:dandelion_yellow': 'minecraft:yellow_dye',
	'minecraft:cactus_green': 'minecraft:green_dye',
	'minecraft:zombie_pigman_spawn_egg': 'minecraft:zombified_piglin_spawn_egg',
	'minecraft:scute': 'minecraft:turtle_scute',
})

# Java 1.13 names whose Bedrock block or item is named differently; a one-word key such as bed
# or banner also matches the end of a coloured name (red_bed, white_banner)
BEDROCK_RENAMES = {
	'beetroots': 'beetroot', 'bricks': 'brick_block', 'cobblestone_stairs': 'stone_stairs', 'cobweb': 'web',
	'comparator': 'unpowered_comparator', 'dead_bush': 'deadbush', 'end_stone_bricks': 'end_bricks', 'grass': 'short_grass',
	'jack_o_lantern': 'lit_pumpkin', 'light_gray_glazed_terracotta': 'silver_glazed_terracotta', 'lily_pad': 'waterlily',
	'magma_block': 'magma', 'melon': 'melon_block', 'moving_piston': 'moving_block', 'nether_bricks': 'nether_brick',
	'nether_portal': 'portal', 'nether_quartz_ore': 'quartz_ore', 'note_block': 'noteblock', 'oak_button': 'wooden_button',
	'oak_door': 'wooden_door', 'oak_fence_gate': 'fence_gate', 'oak_pressure_plate': 'wooden_pressure_plate',
	'oak_trapdoor': 'trapdoor', 'piston_head': 'piston_arm_collision', 'powered_rail': 'golden_rail', 'bed': 'bed',
	'red_nether_bricks': 'red_nether_brick', 'redstone_wall_torch': 'redstone_torch', 'repeater': 'unpowered_repeater',
	'sign': 'standing_sign', 'skeleton_wall_skull': 'skeleton_skull', 'slime_block': 'slime', 'snow_block': 'snow',
	'spawner': 'mob_spawner', 'stone_slab': 'smooth_stone_slab', 'sugar_cane': 'reeds', 'terracotta': 'hardened_clay',
	'tripwire': 'trip_wire', 'wall_torch': 'torch', 'banner': 'standing_banner', 'wall_banner': 'wall_banner',
	'item_frame': 'frame', 'map': 'empty_map', 'furnace_minecart': 'minecart', 'cactus_green': 'green_dye',
	'dandelion_yellow': 'yellow_dye', 'rose_red': 'red_dye', 'spectral_arrow': 'arrow', 'tipped_arrow': 'arrow',
	'knowledge_book': 'book', 'potted_poppy': 'flower_pot',
}

# 1.12 biome ids the world generator writes, by their 1.13+ names
BIOMES_1_12 = {0: 'ocean', 1: 'plains', 2: 'desert', 3: 'mountains', 4: 'forest', 5: 'taiga', 6: 'swamp', 7: 'river', 16: 'beach', 24: 'deep_ocean'}


def write(name, obj):
	raw = json.dumps(obj, separators=(',', ':'), sort_keys=True).encode()
	path = os.path.join(OUT, name)
	with open(path, 'wb') as f:
		with gzip.GzipFile(fileobj=f, mode='wb', mtime=0, filename='') as g:
			g.write(raw)
	print(f'{name}: {len(raw)} bytes of JSON, {os.path.getsize(path)} gzipped')


def parse_state(s):
	if '[' not in s:
		return s, {}
	name, rest = s[:-1].split('[', 1)
	return name, dict(kv.split('=', 1) for kv in rest.split(','))


def state_values(st):
	if st['type'] == 'bool':
		return ['true', 'false']
	if 'values' in st:
		return [str(v) for v in st['values']]
	if st['type'] == 'int':
		# the data gives only the count; these properties count from 1, the rest from 0
		start = 1 if st['name'] in ('layers', 'pickles', 'eggs', 'delay', 'candles', 'flower_amount', 'segment_amount') else 0
		return [str(start + i) for i in range(st['num_values'])]
	raise ValueError(st)


class JavaBlocks:
	def __init__(self, blocks):
		self.by_name = {'minecraft:' + b['name']: b for b in blocks}
		for b in blocks:
			# state ids enumerate the properties with the last one changing fastest; the default
			# computed that way must be the one the data names
			if b.get('states'):
				assert b['minStateId'] <= b['defaultState'] <= b['maxStateId'], b['name']

	def state_id(self, name, props):
		b = self.by_name.get(name)
		if b is None and name in BLOCK_RENAMES:
			b = self.by_name.get(BLOCK_RENAMES[name])
		if b is None:
			return None
		states = b.get('states') or []
		if not states:
			return b['minStateId']
		default_index = b['defaultState'] - b['minStateId']
		# decompose the default into per-property value indices, then apply the props given
		idx = []
		rem = default_index
		for st in reversed(states):
			n = len(state_values(st))
			idx.append(rem % n)
			rem //= n
		idx.reverse()
		for i, st in enumerate(states):
			if st['name'] in props:
				vals = state_values(st)
				if props[st['name']] in vals:
					idx[i] = vals.index(props[st['name']])
		sid = 0
		for i, st in enumerate(states):
			sid = sid * len(state_values(st)) + idx[i]
		return b['minStateId'] + sid


def legacy_block(state):
	bid, meta = state >> 4, state & 15
	return LEGACY['blocks'].get(f'{bid}:{meta}') or LEGACY['blocks'].get(f'{bid}:0')


def type_refs(expr, scope, out):
	# every string in a type expression that names a type is a dependency; field names that
	# happen to match a type only add an unused entry
	if isinstance(expr, str):
		if expr in scope and expr not in out:
			out.add(expr)
			type_refs(scope[expr], scope, out)
	elif isinstance(expr, list):
		for e in expr:
			type_refs(e, scope, out)
	elif isinstance(expr, dict):
		for v in expr.values():
			type_refs(v, scope, out)


def packet_mapper(types):
	return types['packet'][1][0]['type'][1]['mappings']


def strip_java(proto):
	glob = proto['types']
	out = {'types': {}, 'states': {}}
	used_global = set()
	for state, dirs in JAVA_PACKETS.items():
		if state not in proto:
			continue
		out['states'][state] = {}
		for d, names in dirs.items():
			local = proto[state][d]['types']
			mapping = packet_mapper(local)
			switch = local['packet'][1][1]['type'][1]['fields']
			ids = {}
			used_local = set()
			for idhex, name in mapping.items():
				if name not in names:
					continue
				ids[name] = int(idhex, 16)
				tname = switch[name]
				scope = dict(glob, **local)
				deps = set()
				type_refs(tname, scope, deps)
				for t in deps:
					(used_local if t in local else used_global).add(t)
			out['states'][state][d] = {'ids': ids, 'types': {t: local[t] for t in sorted(used_local)}, 'packets': {n: switch[n] for n in ids}}
	# global types reference other global types
	closure = set()
	for t in used_global:
		type_refs(t, glob, closure)
	out['types'] = {t: glob[t] for t in sorted(closure | used_global) if glob[t] != 'native'}
	return out


def nbt_compound_get(tag, key):
	return tag['value'].get(key)


def java(version):
	paths = PATHS['pc'][version]
	proto_no = load(paths['version'] + '/version.json')['version']
	proto = load(paths['protocol'] + '/protocol.json')
	blocks = JavaBlocks(load(paths['blocks'] + '/blocks.json'))
	items = load(paths['items'] + '/items.json')
	entities = load(paths['entities'] + '/entities.json')
	login = load(paths['loginPacket'] + '/loginPacket.json')
	biomes = load(paths['biomes'] + '/biomes.json')
	stripped = strip_java(proto)
	stone = blocks.state_id('minecraft:stone', {})
	block_map = []
	missing = set()
	for state in range(4096):
		s = legacy_block(state)
		sid = None
		if s:
			name, props = parse_state(s)
			sid = blocks.state_id(name, props)
			if sid is None:
				missing.add(name)
		block_map.append(sid if sid is not None else (0 if state >> 4 == 0 else stone))
	item_by_name = {'minecraft:' + i['name']: i['id'] for i in items}
	item_map = {}
	item_rev = {}
	for key, name in LEGACY['items'].items():
		iid = item_by_name.get(name) or item_by_name.get(ITEM_RENAMES.get(name, ''))
		if iid is None:
			missing.add(name)
			continue
		item_map[key] = iid
		item_rev.setdefault(str(iid), key)
	player = next(e['id'] for e in entities if e['name'] == 'player')
	codec = login.get('dimensionCodec')
	registries = None
	min_y, height = 0, 256
	if isinstance(codec, dict) and 'type' not in codec:
		# 1.20.5 on: registries sent entry by entry; keys only, the client has the data in its
		# built-in core pack
		registries = [{'id': rid, 'entries': [e['key'] for e in reg['entries']]} for rid, reg in codec.items()]
		for e in codec['minecraft:dimension_type']['entries']:
			if e['key'] == 'minecraft:overworld':
				min_y = e['value']['value']['min_y']['value']
				height = e['value']['value']['height']['value']
		biome_keys = [e for e in codec['minecraft:worldgen/biome']['entries']]
		biome_ids = {e['key']: i for i, e in enumerate(biome_keys)}
	else:
		# a single NBT codec: the dimension types and biomes with their ids
		dims = codec['value']['minecraft:dimension_type']['value']['value']['value']['value']
		for d in dims:
			if d['name']['value'] == 'minecraft:overworld':
				el = d['element']['value']
				min_y = el.get('min_y', {'value': 0})['value']
				height = el.get('height', {'value': 256})['value']
		bl = codec['value']['minecraft:worldgen/biome']['value']['value']['value']['value']
		biome_ids = {b['name']['value']: b['id']['value'] for b in bl}
	biome_map = {str(k): biome_ids.get('minecraft:' + v, biome_ids.get('minecraft:plains', 0)) for k, v in BIOMES_1_12.items()}
	template = {k: v for k, v in login.items() if not (k == 'dimensionCodec' and registries is not None)}
	out = {
		'protocol': proto_no,
		'name': version,
		'proto': stripped,
		'blocks': block_map,
		'items': item_map,
		'items_rev': item_rev,
		'biomes': biome_map,
		'player_entity': player,
		'login': template,
		'registries': registries,
		'min_y': min_y,
		'height': height,
		'block_states_total': max(b['maxStateId'] for b in blocks.by_name.values()) + 1,
	}
	print(f'java {version} (protocol {proto_no}): {len(missing)} names with no match: {sorted(missing)[:12]}')
	write(f'java-{proto_no}.json.gz', out)
	return proto_no


def le_nbt(tag_type, name, value, out):
	# little-endian NBT as Bedrock hashes block states: type byte, u16 name length, payload
	out += struct.pack('<BH', tag_type, len(name)) + name.encode()
	if tag_type == 1:
		out += struct.pack('<b', value)
	elif tag_type == 3:
		out += struct.pack('<i', value)
	elif tag_type == 8:
		b = value.encode()
		out += struct.pack('<H', len(b)) + b
	elif tag_type == 10:
		for k in sorted(value):
			t, v = value[k]
			le_nbt(t, k, v, out)
		out.append(0)
	else:
		raise ValueError(tag_type)


def bedrock_hash(name, states):
	conv = {}
	for k, v in states.items():
		t = {'byte': 1, 'int': 3, 'string': 8}[v['type']]
		conv[k] = (t, v['value'])
	b = bytearray()
	le_nbt(10, '', {'name': (8, name), 'states': (10, conv)}, b)
	h = 0x811C9DC5
	for c in b:
		h ^= c
		h = (h * 0x01000193) & 0xFFFFFFFF
	return h - (1 << 32) if h >= 1 << 31 else h


def bedrock():
	paths = PATHS['bedrock'][BEDROCK_VERSION]
	proto_no = load(paths['version'] + '/version.json')['version']
	proto = load(paths['protocol'] + '/protocol.json')
	states = load(paths['blockStates'] + '/blockStates.json')
	blocks = load(paths['blocks'] + '/blocks.json')
	items = load(paths['items'] + '/items.json')
	glob = proto['types']
	mapping = glob['mcpe_packet'][1][0]['type'][1]['mappings']
	ids = {name: int(i) for i, name in mapping.items() if name in BEDROCK_PACKETS}
	deps = set()
	for name in ids:
		type_refs('packet_' + name, glob, deps)
	stripped = {'types': {t: glob[t] for t in sorted(deps) if glob[t] != 'native'}, 'ids': ids}
	by_name = {b['name']: b for b in blocks}

	def state_for(java_name, props):
		n = java_name.split(':', 1)[1]
		b = by_name.get(n) or by_name.get(BEDROCK_RENAMES.get(n, '')) or by_name.get(BEDROCK_RENAMES.get(n.split('_', 1)[-1], ''))
		if b is None:
			return None
		st = states[b['defaultState']]
		want = dict(st['states'])
		if 'axis' in props and 'pillar_axis' in want:
			want['pillar_axis'] = dict(want['pillar_axis'], value=props['axis'])
		# keep the default when the translated value is not a real state of the block
		for i in range(b['minStateId'], b['maxStateId'] + 1):
			if states[i]['states'] == want:
				st = states[i]
				break
		return bedrock_hash('minecraft:' + st['name'], st['states'])

	stone = state_for('minecraft:stone', {})
	air = state_for('minecraft:air', {})
	block_map = []
	missing = set()
	for state in range(4096):
		s = legacy_block(state)
		h = None
		if s:
			name, props = parse_state(s)
			h = state_for(name, props)
			if h is None:
				missing.add(name)
		block_map.append(h if h is not None else (air if state >> 4 == 0 else stone))
	item_by_name = {i['name']: i for i in items}
	item_map = {}
	item_rev = {}
	for key, name in LEGACY['items'].items():
		n = name.split(':', 1)[1]
		it = item_by_name.get(n) or item_by_name.get(BEDROCK_RENAMES.get(n, '')) or item_by_name.get(ITEM_RENAMES.get(name, ':').split(':', 1)[1])
		if it is None:
			missing.add(name)
			continue
		bid, meta = (int(x) for x in key.split(':'))
		blk = block_map[(bid << 4) | (meta & 15)] if bid < 256 else 0
		item_map[key] = [it['id'], blk]
		item_rev.setdefault(str(it['id']), key)
	registry = [{'name': 'minecraft:' + i['name'], 'id': i['id'], 'componentBased': i.get('componentBased', False), 'version': i.get('version', 'none'), 'nbt': i.get('nbt')} for i in items]
	out = {
		'protocol': proto_no,
		'name': BEDROCK_VERSION,
		'proto': stripped,
		'blocks': block_map,
		'items': item_map,
		'items_rev': item_rev,
		'item_registry': registry,
	}
	print(f'bedrock {BEDROCK_VERSION} (protocol {proto_no}): {len(missing)} names with no match: {sorted(missing)[:12]}')
	write(f'bedrock-{proto_no}.json.gz', out)


os.makedirs(OUT, exist_ok=True)
for v in JAVA_VERSIONS:
	java(v)
bedrock()
