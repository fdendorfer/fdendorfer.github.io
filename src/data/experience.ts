// Source: LinkedIn profile (Experience section), Dec 2026.
export interface Position {
	company: string;
	role: string;
	location: string;
	start: string; // YYYY-MM
	end: string | null; // null = present
	skills: string;
}

export const experience: Position[] = [
	{
		company: 'jls digital ag',
		role: 'Software Developer',
		location: 'Zurich, Switzerland',
		start: '2022-03',
		end: null,
		skills: 'TypeScript, Web Components',
	},
	{
		company: 'Monex AG',
		role: 'Full Stack Web Developer',
		location: 'Balzers, Liechtenstein',
		start: '2020-06',
		end: '2022-02',
		skills: 'Vue.js, GraphQL',
	},
	{
		company: 'ONAX AG',
		role: 'Software Engineer in Training',
		location: 'Cazis, Switzerland',
		start: '2017-08',
		end: '2019-06',
		skills: '.NET Core, ASP.NET',
	},
];
