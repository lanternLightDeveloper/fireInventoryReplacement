import type { ExtractedInventoryRow } from './inventory-table-extractor';
import type { ExtractedPhoto } from './photo-page-extractor';

export type PhotoMatchStatus = 'matched' | 'group-matched' | 'needs-review' | 'unmatched';

export type PhotoMatchReason =
	| 'room-and-box-id'
	| 'room-box-and-description'
	| 'shared-item-group'
	| 'box-id-room-mismatch'
	| 'description-only'
	| 'multiple-inventory-candidates'
	| 'no-candidate';

export interface PhotoMatch {
	photoId: string;
	status: PhotoMatchStatus;
	reason: PhotoMatchReason;
	matchedInventoryId: string | null;
	candidateInventoryIds: string[];
}

export interface InventoryPhotoReview {
	inventoryId: string;
	status: 'has-photo' | 'shared-group' | 'needs-review' | 'no-photo';
	photoIds: string[];
}

export interface PhotoMatchingResult {
	matches: PhotoMatch[];
	inventoryReview: InventoryPhotoReview[];
	summary: {
		matched: number;
		groupMatched: number;
		needsReview: number;
		unmatched: number;
		inventoryWithPhotos: number;
		inventoryInSharedGroups: number;
		inventoryNeedingReview: number;
		inventoryWithoutPhotos: number;
	};
}

function normalizeText(value: string): string {
	return value
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/\+/g, ' plus ')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim()
		.replace(/\s+/g, ' ');
}

function normalizeBoxId(value: string | null): string | null {
	return value?.trim().toUpperCase() || null;
}

function addToIndex(
	index: Map<string, ExtractedInventoryRow[]>,
	key: string,
	row: ExtractedInventoryRow
): void {
	const existing = index.get(key) ?? [];
	existing.push(row);
	index.set(key, existing);
}

function addPhoto(index: Map<string, string[]>, inventoryId: string, photoId: string): void {
	const existing = index.get(inventoryId) ?? [];
	existing.push(photoId);
	index.set(inventoryId, existing);
}

function uniqueIds(ids: string[]): string[] {
	return [...new Set(ids)];
}

export function matchPhotosToInventory(
	photos: ExtractedPhoto[],
	inventoryRows: ExtractedInventoryRow[]
): PhotoMatchingResult {
	const byRoomAndBox = new Map<string, ExtractedInventoryRow[]>();
	const byBox = new Map<string, ExtractedInventoryRow[]>();
	const byRoomAndDescription = new Map<string, ExtractedInventoryRow[]>();

	// Build inventory lookup indexes.
	for (const row of inventoryRows) {
		const room = row.room ? normalizeText(row.room) : '';
		const boxId = normalizeBoxId(row.boxId);
		const description = normalizeText(row.description);

		if (room && boxId) {
			addToIndex(byRoomAndBox, `${room}|${boxId}`, row);
		}

		if (boxId) {
			addToIndex(byBox, boxId, row);
		}

		if (room && description) {
			addToIndex(byRoomAndDescription, `${room}|${description}`, row);
		}
	}

	const matches: PhotoMatch[] = [];

	const confirmedPhotoIds = new Map<string, string[]>();
	const groupPhotoIds = new Map<string, string[]>();
	const reviewPhotoIds = new Map<string, string[]>();

	for (const photo of photos) {
		const room = normalizeText(photo.room);
		const boxId = normalizeBoxId(photo.boxId);
		const caption = normalizeText(photo.caption);

		const roomBoxCandidates = room && boxId ? (byRoomAndBox.get(`${room}|${boxId}`) ?? []) : [];

		// A photo can only be assigned to an individual object when
		// its description also matches an inventory description.
		if (roomBoxCandidates.length > 0) {
			const exactCandidates = roomBoxCandidates.filter(
				(row) => normalizeText(row.description) === caption
			);

			// Exactly one inventory record matches all three fields.
			if (exactCandidates.length === 1) {
				const candidate = exactCandidates[0];

				addPhoto(confirmedPhotoIds, candidate.id, photo.id);

				matches.push({
					photoId: photo.id,
					status: 'matched',
					reason: 'room-box-and-description',
					matchedInventoryId: candidate.id,
					candidateInventoryIds: [candidate.id]
				});

				continue;
			}

			// Multiple inventory records have the same exact description.
			// Preserve all individual records; do not merge them.
			if (exactCandidates.length > 1) {
				const candidateIds = exactCandidates.map((row) => row.id);

				for (const candidateId of candidateIds) {
					addPhoto(groupPhotoIds, candidateId, photo.id);
				}

				matches.push({
					photoId: photo.id,
					status: 'group-matched',
					reason: 'shared-item-group',
					matchedInventoryId: null,
					candidateInventoryIds: candidateIds
				});

				continue;
			}

			// The box is known, but the caption does not identify
			// any individual inventory record in that box.
			for (const candidate of roomBoxCandidates) {
				addPhoto(reviewPhotoIds, candidate.id, photo.id);
			}

			matches.push({
				photoId: photo.id,
				status: 'needs-review',
				reason: 'multiple-inventory-candidates',
				matchedInventoryId: null,
				candidateInventoryIds: roomBoxCandidates.map((row) => row.id)
			});

			continue;
		}

		// The Box ID exists, but its inventory records are in another room.
		const boxCandidates = boxId ? (byBox.get(boxId) ?? []) : [];

		if (boxCandidates.length > 0) {
			for (const candidate of boxCandidates) {
				addPhoto(reviewPhotoIds, candidate.id, photo.id);
			}

			matches.push({
				photoId: photo.id,
				status: 'needs-review',
				reason: 'box-id-room-mismatch',
				matchedInventoryId: null,
				candidateInventoryIds: boxCandidates.map((row) => row.id)
			});

			continue;
		}

		// Without a usable Box ID, an exact description is only
		// a possible match and must be reviewed by a person.
		const descriptionCandidates =
			room && caption ? (byRoomAndDescription.get(`${room}|${caption}`) ?? []) : [];

		if (descriptionCandidates.length > 0) {
			for (const candidate of descriptionCandidates) {
				addPhoto(reviewPhotoIds, candidate.id, photo.id);
			}

			matches.push({
				photoId: photo.id,
				status: 'needs-review',
				reason:
					descriptionCandidates.length === 1 ? 'description-only' : 'multiple-inventory-candidates',
				matchedInventoryId: null,
				candidateInventoryIds: descriptionCandidates.map((row) => row.id)
			});

			continue;
		}

		// No possible inventory association was found.
		matches.push({
			photoId: photo.id,
			status: 'unmatched',
			reason: 'no-candidate',
			matchedInventoryId: null,
			candidateInventoryIds: []
		});
	}

	// Build inventory-side review records.
	// Keep every associated photo ID, even when an inventory record
	// has both confirmed and unresolved photo associations.
	const inventoryReview = inventoryRows.map((row): InventoryPhotoReview => {
		const confirmed = confirmedPhotoIds.get(row.id) ?? [];
		const group = groupPhotoIds.get(row.id) ?? [];
		const review = reviewPhotoIds.get(row.id) ?? [];

		const photoIds = uniqueIds([...confirmed, ...group, ...review]);

		let status: InventoryPhotoReview['status'] = 'no-photo';

		if (confirmed.length > 0) {
			status = 'has-photo';
		} else if (group.length > 0) {
			status = 'shared-group';
		} else if (review.length > 0) {
			status = 'needs-review';
		}

		return {
			inventoryId: row.id,
			status,
			photoIds
		};
	});

	return {
		matches,
		inventoryReview,
		summary: {
			matched: matches.filter((match) => match.status === 'matched').length,
			groupMatched: matches.filter((match) => match.status === 'group-matched').length,
			needsReview: matches.filter((match) => match.status === 'needs-review').length,
			unmatched: matches.filter((match) => match.status === 'unmatched').length,
			inventoryWithPhotos: inventoryReview.filter((row) => row.status === 'has-photo').length,
			inventoryInSharedGroups: inventoryReview.filter((row) => row.status === 'shared-group')
				.length,
			inventoryNeedingReview: inventoryReview.filter((row) => row.status === 'needs-review').length,
			inventoryWithoutPhotos: inventoryReview.filter((row) => row.status === 'no-photo').length
		}
	};
}
