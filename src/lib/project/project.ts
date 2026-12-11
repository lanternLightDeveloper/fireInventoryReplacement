import type { DocumentScanResult } from '#lib/pdf/document-scanner';
import type { ExtractedInventoryRow } from '#lib/pdf/inventory-table-extractor';
import type { ExtractedPhoto } from '#lib/pdf/photo-page-extractor';
import type { PhotoMatch, PhotoMatchingResult, PhotoMatchReason } from '#lib/pdf/photo-matcher';

// Increment this when the saved project structure changes incompatibly.
export const PROJECT_SCHEMA_VERSION = 1;

// --------------------------------------------------
// User-editable data
// --------------------------------------------------

export interface InventoryUserData {
	clarifiedDescription: string | null;
	confirmedQuantity: string | null;
	personalNotes: string;
	approved: boolean;
}

export interface PhotoUserData {
	clarifiedCaption: string | null;
	personalNotes: string;

	// null = no manual decision made.
	// [] = user explicitly decided this photo has no inventory association.
	// Otherwise, contains the inventory IDs selected by the user.
	linkedInventoryIds: string[] | null;
}

// --------------------------------------------------
// Project records
// --------------------------------------------------

export interface ProjectInventoryItem {
	source: ExtractedInventoryRow;
	user: InventoryUserData;
}

export interface ProjectPhoto {
	source: ExtractedPhoto;
	matching: PhotoMatch;
	user: PhotoUserData;
}

// --------------------------------------------------
// Review issues
// --------------------------------------------------

export type ReviewIssueStatus = 'open' | 'resolved' | 'dismissed';

export type ReviewIssueReason =
	| 'match-needs-review'
	| 'photo-unmatched'
	| 'missing-box-id'
	| 'inventory-without-photo'
	| 'inventory-extraction-warning';

export type ReviewIssueType = 'photo' | 'inventory';

export interface ReviewIssue {
	id: string;
	type: ReviewIssueType;
	status: ReviewIssueStatus;

	photoId: string | null;
	inventoryId: string | null;

	reasons: ReviewIssueReason[];

	// Possible inventory records suggested by the matcher.
	candidateInventoryIds: string[];

	// Preserve the machine's original matching explanation.
	matchReason: PhotoMatchReason | null;

	createdAt: string;
	resolvedAt: string | null;
}

// --------------------------------------------------
// Project metadata and complete structure
// --------------------------------------------------

export interface ProjectMatchingSummary {
	matched: number;
	groupMatched: number;
	needsReview: number;
	unmatched: number;
	inventoryWithPhotos: number;
	inventoryInSharedGroups: number;
	inventoryNeedingReview: number;
	inventoryWithoutPhotos: number;
}

export interface ProjectSourceDocument {
	fileName: string;
	totalPages: number;
}

export interface InventoryProject {
	schemaVersion: number;

	id: string;
	name: string;

	createdAt: string;
	updatedAt: string;

	sourceDocument: ProjectSourceDocument;

	inventoryItems: ProjectInventoryItem[];
	photos: ProjectPhoto[];
	reviewIssues: ReviewIssue[];

	matchingSummary: ProjectMatchingSummary;
}

// --------------------------------------------------
// Project creation
// --------------------------------------------------

function createProjectName(fileName: string): string {
	return fileName.replace(/\.pdf$/i, '').trim() || 'Untitled Project';
}

function createPhotoReviewIssues(
	photos: ExtractedPhoto[],
	matches: PhotoMatch[],
	createdAt: string
): ReviewIssue[] {
	const issues: ReviewIssue[] = [];

	const matchesByPhotoId = new Map(matches.map((match) => [match.photoId, match]));

	for (const photo of photos) {
		const match = matchesByPhotoId.get(photo.id);

		if (!match) {
			throw new Error(`Missing matching result for photo ${photo.id}.`);
		}

		const reasons: ReviewIssueReason[] = [];

		if (match.status === 'needs-review') {
			reasons.push('match-needs-review');
		}

		if (match.status === 'unmatched') {
			reasons.push('photo-unmatched');
		}

		if (photo.extractionStatus === 'missing-box-id') {
			reasons.push('missing-box-id');
		}

		// Don't create a review issue for a photo that needs no attention.
		if (reasons.length === 0) continue;

		issues.push({
			id: crypto.randomUUID(),
			type: 'photo',
			status: 'open',
			photoId: photo.id,
			inventoryId: null,
			reasons,
			candidateInventoryIds: [...match.candidateInventoryIds],
			matchReason: match.reason,
			createdAt,
			resolvedAt: null
		});
	}

	return issues;
}

function createInventoryReviewIssues(
	inventoryRows: ExtractedInventoryRow[],
	createdAt: string
): ReviewIssue[] {
	return inventoryRows
		.filter((row) => row.extractionWarnings.length > 0)
		.map((row) => ({
			id: crypto.randomUUID(),
			type: 'inventory' as const,
			status: 'open' as const,
			photoId: null,
			inventoryId: row.id,
			reasons: ['inventory-extraction-warning' as const],
			candidateInventoryIds: [],
			matchReason: null,
			createdAt,
			resolvedAt: null
		}));
}

export function createProject(
	fileName: string,
	scanResult: DocumentScanResult,
	matchingResult: PhotoMatchingResult,
	projectName?: string
): InventoryProject {
	const now = new Date().toISOString();

	const matchesByPhotoId = new Map(matchingResult.matches.map((match) => [match.photoId, match]));

	// Every extracted photo must have a matching result.
	for (const photo of scanResult.photos) {
		if (!matchesByPhotoId.has(photo.id)) {
			throw new Error(`Photo ${photo.id} has no matching result.`);
		}
	}

	const inventoryItems: ProjectInventoryItem[] = scanResult.inventoryRows.map((row) => ({
		source: row,
		user: {
			clarifiedDescription: null,
			confirmedQuantity: null,
			personalNotes: '',
			replacementPrice: null,
			approved: false
		}
	}));

	const photos: ProjectPhoto[] = scanResult.photos.map((photo) => {
		const matching = matchesByPhotoId.get(photo.id);

		if (!matching) {
			throw new Error(`Photo ${photo.id} has no matching result.`);
		}

		return {
			source: photo,
			matching,
			user: {
				clarifiedCaption: null,
				personalNotes: '',
				linkedInventoryIds: null
			}
		};
	});

	const reviewIssues = [
		...createPhotoReviewIssues(scanResult.photos, matchingResult.matches, now),
		...createInventoryReviewIssues(scanResult.inventoryRows, now)
	];

	return {
		schemaVersion: PROJECT_SCHEMA_VERSION,

		id: crypto.randomUUID(),
		name: projectName?.trim() || createProjectName(fileName),

		createdAt: now,
		updatedAt: now,

		sourceDocument: {
			fileName,
			totalPages: scanResult.totalPages
		},

		inventoryItems,
		photos,
		reviewIssues,

		matchingSummary: { ...matchingResult.summary }
	};
}

export interface ProjectStats {
	totalInventory: number;
	approvedInventory: number;
	pendingInventory: number;
	totalPhotos: number;
	openReviewIssues: number;
	resolvedReviewIssues: number;
}

export interface ProjectRoom {
	name: string;
	totalItems: number;
	approvedItems: number;
	pendingItems: number;
	items: ProjectInventoryItem[];
}

export function getProjectStats(project: InventoryProject): ProjectStats {
	const approvedInventory = project.inventoryItems.filter((item) => item.user.approved).length;

	return {
		totalInventory: project.inventoryItems.length,
		approvedInventory,
		pendingInventory: project.inventoryItems.length - approvedInventory,
		totalPhotos: project.photos.length,
		openReviewIssues: project.reviewIssues.filter((issue) => issue.status === 'open').length,
		resolvedReviewIssues: project.reviewIssues.filter((issue) => issue.status === 'resolved').length
	};
}

export function getProjectRooms(project: InventoryProject): ProjectRoom[] {
	const rooms = new Map<string, ProjectRoom>();

	for (const item of project.inventoryItems) {
		const name = item.source.room?.trim() || 'Unassigned';

		let room = rooms.get(name);

		if (!room) {
			room = {
				name,
				totalItems: 0,
				approvedItems: 0,
				pendingItems: 0,
				items: []
			};

			rooms.set(name, room);
		}

		room.items.push(item);
		room.totalItems++;

		if (item.user.approved) {
			room.approvedItems++;
		} else {
			room.pendingItems++;
		}
	}

	return [...rooms.values()].sort((a, b) => {
		if (a.name === 'Unassigned') return 1;
		if (b.name === 'Unassigned') return -1;

		return a.name.localeCompare(b.name);
	});
}

export interface InventoryUserData {
	clarifiedDescription: string | null;
	confirmedQuantity: string | null;
	personalNotes: string;
	replacementPrice: string | null;
	approved: boolean;
}
