/** What the map is made of. Everything with a licence that asks for it is named here. */
const SOURCES: [what: string, who: string, link: string, licence?: string][] = [
	['Builds', 'BuildTheEarth teams', 'https://buildtheearth.net'],
	['Claims and teams', 'BuildTheEarth', 'https://buildtheearth.net'],
	[
		'Roads, borders, names and search',
		'© OpenStreetMap contributors',
		'https://www.openstreetmap.org/copyright',
		'ODbL',
	],
	['Map tiles', '© OpenMapTiles', 'https://openmaptiles.org', 'CC BY 4.0'],
	['Map tile server', 'OpenFreeMap', 'https://openfreemap.org'],
	['Search for addresses', 'Nominatim', 'https://nominatim.org'],
	['Towns and regions', 'GeoNames', 'https://www.geonames.org', 'CC BY 4.0'],
	[
		'Land cover',
		'© ESA WorldCover project 2021, contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium',
		'https://esa-worldcover.org',
		'CC BY 4.0',
	],
	['Elevation', 'Mapzen terrain tiles', 'https://github.com/tilezen/joerd/blob/master/docs/attribution.md'],
	['Countries of players', 'Natural Earth', 'https://www.naturalearthdata.com'],
	['Flags', 'flag-icons', 'https://github.com/lipis/flag-icons', 'MIT'],
	['3D globe', 'CesiumJS', 'https://cesium.com/platform/cesiumjs/', 'Apache 2.0'],
]

const link = (text: string, href: string) => {
	const a = document.createElement('a')
	a.textContent = text
	a.href = href
	a.target = '_blank'
	a.rel = 'noopener'
	return a
}

/** The line at the bottom of the map, and the sheet with everything it is made of. */
export function setUpCredits(closeIcon: Element) {
	const line = document.querySelector<HTMLElement>('#credits')!
	const sheet = document.querySelector<HTMLDialogElement>('#sources')!
	const more = document.createElement('button')
	const close = document.createElement('button')
	const title = document.createElement('h2')
	const list = document.createElement('dl')
	const note = document.createElement('p')
	more.type = close.type = 'button'
	more.textContent = 'Map data'
	more.setAttribute('aria-haspopup', 'dialog')
	more.onclick = () => sheet.showModal()
	const builders = document.createElement('span')
	builders.append(
		'Built by ',
		link('BuildTheEarth', 'https://buildtheearth.net'),
		' teams',
		document.createElement('i'),
	)
	line.append(
		builders,
		'© ',
		link('OpenStreetMap', 'https://www.openstreetmap.org/copyright'),
		', ',
		link('OpenMapTiles', 'https://openmaptiles.org'),
		document.createElement('i'),
		more,
	)

	close.className = 'close'
	close.ariaLabel = 'Close'
	close.append(closeIcon)
	close.onclick = () => sheet.close()
	title.textContent = 'What this map is made of'
	for (const [what, who, href, licence] of SOURCES) {
		const name = document.createElement('dt')
		const by = document.createElement('dd')
		name.textContent = what
		by.append(link(who, href), licence ? `, ${licence}` : '')
		list.append(name, by)
	}
	note.textContent = 'Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.'
	const content = document.createElement('div')
	content.append(title, list, note)
	sheet.append(close, content)
	sheet.onclick = (event) => event.target === sheet && sheet.close() // beside it
}
