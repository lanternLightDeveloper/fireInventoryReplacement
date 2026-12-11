<script lang="ts">
	import { PdfReader } from '#lib/pdf/pdf-reader';

	import {
		scanDocument,
		scanSinglePage,
		type DocumentScanResult,
		type ScanProgress,
		type SinglePageScanResult,
		type ScannedImage
	} from '#lib/pdf/document-scanner';

	import { matchPhotosToInventory, type PhotoMatchingResult } from '#lib/pdf/photo-matcher';

	import {
		createProject,
		type InventoryProject,
		type ProjectInventoryItem,
		getProjectStats,
		getProjectRooms
	} from '#lib/project/project';

	let reader = $state<PdfReader | null>(null);
	let fileName = $state('');
	let pageCount = $state(0);

	let loading = $state(false);
	let scanning = $state(false);
	let testingPage = $state(false);

	let error = $state('');
	let status = $state('');

	let testPageNumber = $state(632);
	let pageTestResult = $state<SinglePageScanResult | null>(null);

	let testImages = $state<{ url: string; image: ScannedImage }[]>([]);

	let scanProgress = $state<ScanProgress | null>(null);
	let scanResult = $state<DocumentScanResult | null>(null);
	let matchingResult = $state<PhotoMatchingResult | null>(null);

	let project = $state<InventoryProject | null>(null);

	let progressPercent = $derived(
		scanProgress && scanProgress.totalPages > 0
			? Math.round((scanProgress.processedPages / scanProgress.totalPages) * 100)
			: 0
	);

	function clearTestImages() {
		for (const image of testImages) {
			URL.revokeObjectURL(image.url);
		}

		testImages = [];
	}

	async function openPdf(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];

		if (!file) return;

		loading = true;
		error = '';
		status = 'Opening PDF...';

		project = null;
		scanProgress = null;
		scanResult = null;
		matchingResult = null;
		pageTestResult = null;

		clearTestImages();

		try {
			await reader?.destroy();
			reader = null;

			reader = await PdfReader.open(file);

			fileName = file.name;
			pageCount = reader.pageCount;

			testPageNumber = Math.min(632, pageCount);

			status = `PDF opened successfully. ${pageCount} pages found.`;
		} catch (err) {
			error = err instanceof Error ? err.message : 'Unable to open PDF.';
			status = '';
		} finally {
			loading = false;
		}
	}

	async function runSinglePageTest() {
		if (!reader || scanning || testingPage || loading) return;

		testingPage = true;
		error = '';
		status = `Testing page ${testPageNumber}...`;

		pageTestResult = null;
		clearTestImages();

		try {
			const result = await scanSinglePage(reader, testPageNumber);

			pageTestResult = result;

			testImages = result.images.map((image) => ({
				url: URL.createObjectURL(image.blob),
				image
			}));

			status = `Page ${testPageNumber} test complete.`;
		} catch (err) {
			error = err instanceof Error ? err.message : 'Page test failed.';
			status = '';
		} finally {
			testingPage = false;
		}
	}

	async function runDocumentScan() {
		if (!reader || scanning || testingPage || loading) return;

		scanning = true;
		error = '';
		status = 'Scanning document...';

		scanProgress = null;
		scanResult = null;
		matchingResult = null;
		project = null;

		pageTestResult = null;
		clearTestImages();

		const startedAt = performance.now();

		console.group('Full PDF document scan');
		console.log('Starting full scan:', {
			fileName,
			totalPages: reader.pageCount,
			startedAt: new Date().toLocaleTimeString()
		});

		try {
			console.log('Calling scanDocument()...');

			const result = await scanDocument(reader, (progress) => {
				scanProgress = progress;

				const elapsedSeconds = ((performance.now() - startedAt) / 1000).toFixed(2);

				console.log(`Page ${progress.processedPages}/${progress.totalPages} complete`, {
					elapsedSeconds,
					photoPages: progress.photoPages,
					unrecognizedPhotoPages: progress.unrecognizedPhotoPages,
					photos: progress.photoCount,
					images: progress.imageCount,
					inventoryRows: progress.inventoryCount
				});
			});

			console.log('scanDocument() returned successfully.', {
				totalPages: result.totalPages,
				photoPages: result.photoPages,
				photos: result.photoCount,
				images: result.imageCount,
				inventoryRows: result.inventoryCount,
				elapsedSeconds: ((performance.now() - startedAt) / 1000).toFixed(2)
			});

			scanResult = result;

			console.log('Starting photo matching...');
			const matches = matchPhotosToInventory(result.photos, result.inventoryRows);

			console.log('Photo matching complete:', {
				matched: matches.summary.matched,
				groupMatched: matches.summary.groupMatched,
				needsReview: matches.summary.needsReview,
				unmatched: matches.summary.unmatched
			});

			matchingResult = matches;

			console.log('Creating project...');
			project = createProject(fileName, result, matches);

			console.log('Project creation complete.');

			status = 'Document processing complete. Project created.';

			console.log(
				`FULL SCAN COMPLETE in ${((performance.now() - startedAt) / 1000).toFixed(2)} seconds.`
			);
		} catch (err) {
			console.error('FULL SCAN FAILED:', err);

			error = err instanceof Error ? err.message : 'Document scan failed.';

			status = '';
		} finally {
			scanning = false;
			console.log('Full scan function exited.');
			console.groupEnd();
		}
	}

	function setInventoryApproval(item: ProjectInventoryItem, approved: boolean) {
		if (!project) return;

		item.user.approved = approved;
		project.updatedAt = new Date().toISOString();
	}
</script>

<svelte:head>
	<title>Inventory Recovery</title>
</svelte:head>

<main>
	<h1>Inventory Recovery</h1>

	<section>
		<h2>Open insurance PDF</h2>

		<input
			type="file"
			accept="application/pdf,.pdf"
			onchange={openPdf}
			disabled={loading || scanning || testingPage}
		/>

		{#if fileName}
			<p><strong>File:</strong> {fileName}</p>
			<p><strong>Pages:</strong> {pageCount}</p>
		{/if}
	</section>

	{#if status}
		<p class="status">{status}</p>
	{/if}

	{#if error}
		<p class="error">{error}</p>
	{/if}

	{#if reader}
		<section>
			<h2>Test a single page</h2>

			<p>Test extraction and image-to-caption matching without scanning the entire document.</p>

			<div class="page-test-controls">
				<label>
					Page number
					<input
						type="number"
						min="1"
						max={pageCount}
						bind:value={testPageNumber}
						disabled={loading || scanning || testingPage}
					/>
				</label>

				<button
					onclick={runSinglePageTest}
					disabled={loading ||
						scanning ||
						testingPage ||
						!Number.isInteger(testPageNumber) ||
						testPageNumber < 1 ||
						testPageNumber > pageCount}
				>
					{testingPage ? 'Testing page...' : 'Test page'}
				</button>
			</div>
		</section>

		{#if pageTestResult}
			<section>
				<h3>Page {pageTestResult.pageNumber} test results</h3>

				<p>Page type: {pageTestResult.status}</p>
				<p>Inventory records: {pageTestResult.inventoryRows.length}</p>
				<p>Photo captions: {pageTestResult.photos.length}</p>
				<p>Images extracted: {pageTestResult.images.length}</p>

				<h3>Image-to-caption associations</h3>

				{#if testImages.length > 0}
					<div class="test-images">
						{#each testImages as entry (entry.image.id)}
							<figure>
								<img src={entry.url} alt={`Extracted image ${entry.image.imageId}`} />

								<figcaption>
									<strong>{entry.image.imageId}</strong>

									{#if entry.image.photoId}
										{#each pageTestResult.photos.filter((photo) => photo.id === entry.image.photoId) as photo}
											<p>{photo.caption}</p>
										{/each}
										<p>Photo ID: {entry.image.photoId}</p>
									{:else}
										<p>Uncaptioned image</p>
									{/if}
								</figcaption>
							</figure>
						{/each}
					</div>
				{:else}
					<p>No images found on this page.</p>
				{/if}

				{#if pageTestResult.photos.length > 0}
					<h3>Extracted captions</h3>

					<ul>
						{#each pageTestResult.photos as photo (photo.id)}
							<li>
								{photo.caption}
								<small>
									Box ID: {photo.boxId ?? 'Missing'}
								</small>
							</li>
						{/each}
					</ul>
				{/if}
			</section>
		{/if}

		<section>
			<h2>Process entire document</h2>

			<p>
				When your page tests look correct, scan the complete PDF and create the inventory project.
			</p>

			<button onclick={runDocumentScan} disabled={loading || scanning || testingPage}>
				{scanning ? 'Scanning document...' : 'Scan entire document'}
			</button>

			{#if scanning && scanProgress}
				<div class="progress-section">
					<h3>Processing progress</h3>

					<div class="progress-heading">
						<strong>
							{progressPercent}% complete
						</strong>

						<span>
							{scanProgress.processedPages.toLocaleString()}
							/
							{scanProgress.totalPages.toLocaleString()} pages
						</span>
					</div>

					<progress value={scanProgress.processedPages} max={scanProgress.totalPages}></progress>

					<div class="progress-stats">
						<div>
							<strong>{scanProgress.inventoryCount.toLocaleString()}</strong>
							<span>Inventory records</span>
						</div>

						<div>
							<strong>{scanProgress.photoCount.toLocaleString()}</strong>
							<span>Photo captions</span>
						</div>

						<div>
							<strong>{scanProgress.imageCount.toLocaleString()}</strong>
							<span>Images extracted</span>
						</div>

						<div>
							<strong>{scanProgress.photoPages.toLocaleString()}</strong>
							<span>Photo pages</span>
						</div>

						<div>
							<strong>
								{scanProgress.unrecognizedPhotoPages.toLocaleString()}
							</strong>
							<span>Unrecognized photo pages</span>
						</div>
					</div>
				</div>
			{/if}
		</section>
	{/if}

	{#if scanResult && matchingResult}
		<section>
			<h2>Processing results</h2>

			<h3>PDF extraction</h3>
			<p>Total pages: {scanResult.totalPages}</p>
			<p>Inventory records: {scanResult.inventoryCount}</p>
			<p>Photos extracted: {scanResult.photoCount}</p>
			<p>Images extracted: {scanResult.imageCount}</p>
			<p>Photo pages: {scanResult.photoPages}</p>
			<p>
				Unrecognized photo pages:
				{scanResult.unrecognizedPhotoPages}
			</p>

			<h3>Photo matching</h3>
			<p>Individual matches: {matchingResult.summary.matched}</p>
			<p>Group matches: {matchingResult.summary.groupMatched}</p>
			<p>Needs review: {matchingResult.summary.needsReview}</p>
			<p>Unmatched: {matchingResult.summary.unmatched}</p>

			<h3>Inventory photo coverage</h3>
			<p>
				Inventory with photos:
				{matchingResult.summary.inventoryWithPhotos}
			</p>
			<p>
				Inventory in shared groups:
				{matchingResult.summary.inventoryInSharedGroups}
			</p>
			<p>
				Inventory needing review:
				{matchingResult.summary.inventoryNeedingReview}
			</p>
			<p>
				Inventory without photos:
				{matchingResult.summary.inventoryWithoutPhotos}
			</p>
		</section>
	{/if}

	{#if project}
		<section>
			<h2>Project created</h2>

			<p><strong>Name:</strong> {project.name}</p>
			<p><strong>Project ID:</strong> {project.id}</p>

			<h3>Project contents</h3>

			<p>Inventory records: {project.inventoryItems.length}</p>
			<p>Photo records: {project.photos.length}</p>
			<p>Review issues: {project.reviewIssues.length}</p>

			<p>
				Open review issues:
				{project.reviewIssues.filter((issue) => issue.status === 'open').length}
			</p>
		</section>

		{@const stats = getProjectStats(project)}
		{@const rooms = getProjectRooms(project)}

		<h3>Project progress</h3>

		<p>Approved: {stats.approvedInventory}</p>
		<p>Pending: {stats.pendingInventory}</p>
		<p>Open review issues: {stats.openReviewIssues}</p>

		<h3>Rooms</h3>

		{#each rooms as room (room.name)}
			<details class="room">
				<summary>
					<strong>{room.name}</strong>
					<span>
						{room.approvedItems}/{room.totalItems} approved
					</span>
				</summary>

				<div class="room-inventory">
					{#each room.items as item (item.source.id)}
						<article class="inventory-item">
							<label>
								<input
									type="checkbox"
									checked={item.user.approved}
									onchange={(event) =>
										setInventoryApproval(item, (event.currentTarget as HTMLInputElement).checked)}
								/>
								<strong>
									{item.source.description || 'Missing description'}
								</strong>
							</label>

							<dl>
								<div>
									<dt>Quantity</dt>
									<dd>{item.source.quantity ?? '—'}</dd>
								</div>

								<div>
									<dt>Box ID</dt>
									<dd>{item.source.boxId ?? '—'}</dd>
								</div>

								<div>
									<dt>Item ID</dt>
									<dd>{item.source.itemId ?? '—'}</dd>
								</div>

								<div>
									<dt>Status</dt>
									<dd>{item.source.status ?? '—'}</dd>
								</div>

								<div class="inventory-price">
									<label>
										Replacement price (each)
										<input
											type="number"
											min="0"
											step="0.01"
											placeholder="0.00"
											value={item.user.replacementPrice ?? ''}
											onchange={(event) => {
												item.user.replacementPrice =
													(event.currentTarget as HTMLInputElement).value || null;

												if (project) {
													project.updatedAt = new Date().toISOString();
												}
											}}
										/>
									</label>
								</div>

								<div>
									<dt>Source notes</dt>
									<dd>{item.source.notes || '—'}</dd>
								</div>
							</dl>
						</article>
					{/each}
				</div>
			</details>
		{/each}
	{/if}
</main>

<style>
	main {
		max-width: 1100px;
		margin: 0 auto;
		padding: 2rem;
	}

	section {
		margin-block: 2rem;
		padding: 1.25rem;
		border: 1px solid #8885;
		border-radius: 0.75rem;
	}

	button {
		padding: 0.7rem 1.1rem;
		cursor: pointer;
	}

	button:disabled {
		cursor: not-allowed;
		opacity: 0.55;
	}

	.status {
		padding: 0.75rem;
		border-radius: 0.5rem;
		background: #8882;
	}

	.error {
		padding: 0.75rem;
		border-radius: 0.5rem;
		background: #d33a;
	}

	.page-test-controls {
		display: flex;
		align-items: end;
		gap: 1rem;
		flex-wrap: wrap;
	}

	.page-test-controls label {
		display: grid;
		gap: 0.35rem;
	}

	.page-test-controls input {
		width: 110px;
		padding: 0.6rem;
	}

	.progress-section {
		margin-top: 1.5rem;
	}

	.progress-heading {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
		margin-bottom: 0.5rem;
	}

	progress {
		display: block;
		width: 100%;
		height: 1.25rem;
	}

	.progress-stats {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
		gap: 1rem;
		margin-top: 1.25rem;
	}

	.progress-stats div {
		display: grid;
		gap: 0.25rem;
	}

	.progress-stats strong {
		font-size: 1.35rem;
	}

	.progress-stats span {
		font-size: 0.9rem;
		opacity: 0.75;
	}

	.test-images {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
		gap: 1rem;
	}

	.test-images figure {
		margin: 0;
		padding: 0.75rem;
		border: 1px solid #8885;
		border-radius: 0.5rem;
	}

	.test-images img {
		display: block;
		width: 100%;
		height: 180px;
		object-fit: contain;
	}

	.test-images figcaption {
		margin-top: 0.5rem;
		overflow-wrap: anywhere;
	}

	.test-images figcaption p {
		margin-block: 0.35rem;
	}

	.test-images small {
		display: block;
	}

	.room {
		margin-block: 0.75rem;
		border: 1px solid #8885;
		border-radius: 0.5rem;
	}

	.room summary {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
		padding: 1rem;
		cursor: pointer;
	}

	.room-inventory {
		padding: 0 1rem 1rem;
	}

	.inventory-item {
		padding: 1rem 0;
		border-top: 1px solid #8885;
	}

	.inventory-item > label {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}

	.inventory-item dl {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
		gap: 0.75rem;
		margin-top: 0.75rem;
	}

	.inventory-item dl div {
		min-width: 0;
	}

	.inventory-item dt {
		font-size: 0.8rem;
		opacity: 0.7;
	}

	.inventory-item dd {
		margin: 0.25rem 0 0;
		overflow-wrap: anywhere;
	}

	.inventory-price label {
		display: grid;
		gap: 0.35rem;
	}

	.inventory-price input {
		max-width: 140px;
		padding: 0.4rem;
	}

	@media (max-width: 600px) {
		main {
			padding: 1rem;
		}

		.progress-heading {
			flex-direction: column;
		}

		.room summary {
			flex-direction: column;
		}
	}
</style>
