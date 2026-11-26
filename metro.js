// Delhi NCR Metro Network (DMRC, NMRC Aqua Line, Airport Express, Gurugram Rapid Metro)
// Coordinates are approximate station locations; for full GTFS schedules load otd.delhi.gov.in into SQLite.
export const LINES = {
  Yellow: {
    color: '#F5C518',
    stops: [
      'Huda City Centre', 'IFFCO Chowk', 'MG Road', 'Sikanderpur', 'Guru Dronacharya',
      'Arjan Garh', 'Ghitorni', 'Sultanpur', 'Chhatarpur', 'Qutub Minar', 'Saket',
      'Malviya Nagar', 'Hauz Khas', 'Green Park', 'AIIMS', 'INA', 'Central Secretariat',
      'Rajiv Chowk', 'New Delhi', 'Chandni Chowk', 'Kashmere Gate', 'Civil Lines',
      'Vishwavidyalaya', 'Azadpur'
    ]
  },
  Blue: {
    color: '#2D7BF0',
    stops: [
      'Dwarka Sector 21', 'Dwarka', 'Janakpuri West', 'Rajouri Garden', 'Kirti Nagar',
      'Karol Bagh', 'Rajiv Chowk', 'Mandi House', 'Yamuna Bank', 'Akshardham',
      'Mayur Vihar-I', 'Noida Sector 15', 'Noida Sector 16', 'Noida Sector 18',
      'Botanical Garden', 'Golf Course', 'Noida City Centre', 'Noida Sector 34',
      'Noida Sector 52', 'Noida Sector 61', 'Noida Sector 59', 'Noida Sector 62',
      'Noida Electronic City'
    ]
  },
  BlueBranch: {
    color: '#2D7BF0',
    stops: ['Yamuna Bank', 'Karkarduma', 'Anand Vihar', 'Vaishali']
  },
  Magenta: {
    color: '#E0489E',
    stops: [
      'Janakpuri West', 'Terminal 1 IGI Airport', 'Munirka', 'Hauz Khas',
      'Kalkaji Mandir', 'Kalindi Kunj', 'Okhla Bird Sanctuary', 'Botanical Garden'
    ]
  },
  Aqua: {
    color: '#65C2B7',
    stops: [
      'Noida Sector 51', 'Noida Sector 76', 'Noida Sector 101', 'NSEZ',
      'Knowledge Park II', 'Pari Chowk', 'Depot Station'
    ]
  },
  Red: {
    color: '#E53935',
    stops: [
      'Rithala', 'Netaji Subhash Place', 'Inderlok', 'Tis Hazari',
      'Kashmere Gate', 'Shastri Park', 'Welcome', 'Dilshad Garden', 'Shaheed Sthal'
    ]
  },
  Violet: {
    color: '#8E44AD',
    stops: [
      'Kashmere Gate', 'Lal Quila', 'Mandi House', 'Janpath', 'Central Secretariat',
      'Khan Market', 'Lajpat Nagar', 'Nehru Place', 'Kalkaji Mandir', 'Badarpur Border',
      'Escorts Mujesar'
    ]
  },
  Pink: {
    color: '#EC6FA6',
    stops: [
      'Azadpur', 'Netaji Subhash Place', 'Rajouri Garden', 'Durgabai Deshmukh South Campus',
      'Sarojini Nagar', 'INA', 'Lajpat Nagar', 'Mayur Vihar-I', 'Anand Vihar',
      'Karkarduma', 'Welcome', 'Shiv Vihar'
    ]
  },
  Green: {
    color: '#2E9E5B',
    stops: ['Inderlok', 'Ashok Park Main', 'Punjabi Bagh', 'Peeragarhi', 'Nangloi', 'Mundka', 'Brigadier Hoshiar Singh']
  },
  Grey: {
    color: '#90A4AE',
    stops: ['Dwarka', 'Najafgarh', 'Dhansa Bus Stand']
  },
  Orange: {
    color: '#FF7A00',
    stops: ['New Delhi', 'Shivaji Stadium', 'Dhaula Kuan', 'Delhi Aerocity', 'IGI Airport T3', 'Dwarka Sector 21']
  },
  Rapid: {
    color: '#00BCD4',
    stops: ['Sikanderpur', 'DLF Phase 2', 'Belvedere Towers', 'Cyber City', 'Moulsari Avenue', 'DLF Phase 3', 'Sector 55-56']
  }
};

export const STATIONS = {
  // Yellow Line
  'Huda City Centre': [28.4592, 77.0724], 'IFFCO Chowk': [28.4723, 77.0723],
  'MG Road': [28.4796, 77.0803], 'Sikanderpur': [28.4817, 77.0935],
  'Guru Dronacharya': [28.4818, 77.1022], 'Arjan Garh': [28.4807, 77.1250],
  'Ghitorni': [28.4939, 77.1488], 'Sultanpur': [28.4986, 77.1613],
  'Chhatarpur': [28.5069, 77.1747], 'Qutub Minar': [28.5128, 77.1858],
  'Saket': [28.5206, 77.2012], 'Malviya Nagar': [28.5283, 77.2059],
  'Hauz Khas': [28.5435, 77.2066], 'Green Park': [28.5588, 77.2066],
  'AIIMS': [28.5663, 77.2073], 'INA': [28.5754, 77.2094],
  'Central Secretariat': [28.6149, 77.2123], 'Rajiv Chowk': [28.6328, 77.2197],
  'New Delhi': [28.6429, 77.2219], 'Chandni Chowk': [28.6579, 77.2301],
  'Kashmere Gate': [28.6675, 77.2282], 'Civil Lines': [28.6773, 77.2250],
  'Vishwavidyalaya': [28.6949, 77.2148], 'Azadpur': [28.7070, 77.1805],

  // Blue Line & Vaishali Branch
  'Dwarka Sector 21': [28.5523, 77.0583], 'Dwarka': [28.6156, 77.0220],
  'Janakpuri West': [28.6295, 77.0777], 'Rajouri Garden': [28.6491, 77.1219],
  'Kirti Nagar': [28.6557, 77.1506], 'Karol Bagh': [28.6440, 77.1885],
  'Mandi House': [28.6254, 77.2347], 'Yamuna Bank': [28.6233, 77.2680],
  'Akshardham': [28.6178, 77.2795], 'Mayur Vihar-I': [28.6044, 77.2943],
  'Noida Sector 15': [28.5855, 77.3118], 'Noida Sector 16': [28.5788, 77.3174],
  'Noida Sector 18': [28.5708, 77.3260], 'Botanical Garden': [28.5640, 77.3340],
  'Golf Course': [28.5619, 77.3418], 'Noida City Centre': [28.5746, 77.3561],
  'Noida Sector 34': [28.5826, 77.3623], 'Noida Sector 52': [28.5895, 77.3667],
  'Noida Sector 61': [28.6000, 77.3731], 'Noida Sector 59': [28.6089, 77.3741],
  'Noida Sector 62': [28.6260, 77.3650], 'Noida Electronic City': [28.6288, 77.3776],
  'Karkarduma': [28.6486, 77.3052], 'Anand Vihar': [28.6469, 77.3160],
  'Vaishali': [28.6499, 77.3397],

  // Magenta Line
  'Terminal 1 IGI Airport': [28.5621, 77.1187], 'Munirka': [28.5579, 77.1740],
  'Kalkaji Mandir': [28.5494, 77.2586], 'Kalindi Kunj': [28.5427, 77.3145],
  'Okhla Bird Sanctuary': [28.5545, 77.3258],

  // Aqua Line (NMRC)
  'Noida Sector 51': [28.5843, 77.3649], 'Noida Sector 76': [28.5656, 77.3827],
  'Noida Sector 101': [28.5543, 77.3863], 'NSEZ': [28.5327, 77.4041],
  'Knowledge Park II': [28.4770, 77.5028], 'Pari Chowk': [28.4688, 77.5143],
  'Depot Station': [28.4445, 77.5452],

  // Red Line
  'Rithala': [28.7208, 77.1072], 'Netaji Subhash Place': [28.6961, 77.1523],
  'Inderlok': [28.6732, 77.1704], 'Tis Hazari': [28.6671, 77.2165],
  'Shastri Park': [28.6681, 77.2500], 'Welcome': [28.6718, 77.2775],
  'Dilshad Garden': [28.6758, 77.3215], 'Shaheed Sthal': [28.6708, 77.4155],

  // Violet Line
  'Lal Quila': [28.6559, 77.2382], 'Janpath': [28.6251, 77.2194],
  'Khan Market': [28.6001, 77.2270], 'Lajpat Nagar': [28.5707, 77.2367],
  'Nehru Place': [28.5514, 77.2516], 'Badarpur Border': [28.4932, 77.3030],
  'Escorts Mujesar': [28.3702, 77.3148],

  // Pink Line
  'Durgabai Deshmukh South Campus': [28.5890, 77.1695], 'Sarojini Nagar': [28.5746, 77.1947],
  'Shiv Vihar': [28.7287, 77.2902],

  // Green Line
  'Ashok Park Main': [28.6716, 77.1553], 'Punjabi Bagh': [28.6730, 77.1325],
  'Peeragarhi': [28.6798, 77.0928], 'Nangloi': [28.6824, 77.0648],
  'Mundka': [28.6825, 77.0303], 'Brigadier Hoshiar Singh': [28.6980, 76.9192],

  // Grey Line
  'Najafgarh': [28.6126, 76.9825], 'Dhansa Bus Stand': [28.6120, 76.9718],

  // Orange Line (Airport Express)
  'Shivaji Stadium': [28.6290, 77.2119], 'Dhaula Kuan': [28.5919, 77.1616],
  'Delhi Aerocity': [28.5488, 77.1209], 'IGI Airport T3': [28.5562, 77.0869],

  // Rapid Metro Gurugram
  'DLF Phase 2': [28.4883, 77.0888], 'Belvedere Towers': [28.4960, 77.0933],
  'Cyber City': [28.4950, 77.0890], 'Moulsari Avenue': [28.5023, 77.0942],
  'DLF Phase 3': [28.4936, 77.0937], 'Sector 55-56': [28.4239, 77.1046]
};

// Quick place lookup (matched by keyword, longest match wins). Anything else falls back to TomTom/Nominatim.
export const PLACES = {
  'worldmark': { name: 'Worldmark, Sector 65, Gurugram', ll: [28.4054, 77.0587] },
  'bennett': { name: 'Bennett University, Greater Noida', ll: [28.4496, 77.5836] },
  'amity': { name: 'Amity University, Sector 125, Noida', ll: [28.5442, 77.3337] },
  'cyber hub': { name: 'Cyber Hub, Gurugram', ll: [28.4950, 77.0890] },
  'cyber city': { name: 'DLF Cyber City, Gurugram', ll: [28.4985, 77.0985] },
  'skymark': { name: 'Skymark One, Sector 98, Noida', ll: [28.533963, 77.36377] },
  'skymarkone': { name: 'Skymark One, Sector 98, Noida', ll: [28.533963, 77.36377] },
  'superplex': { name: 'Logix Superplex, Sector 32, Noida', ll: [28.5746, 77.3561] },
  'logix': { name: 'Logix City Centre, Sector 32, Noida', ll: [28.5746, 77.3561] },
  'millennium city': { name: 'Millennium City Centre, Gurugram', ll: [28.4592, 77.0724] },
  'millenium city': { name: 'Millennium City Centre, Gurugram', ll: [28.4592, 77.0724] },
  'connaught': { name: 'Connaught Place, Delhi', ll: [28.6315, 77.2167] },
  'india gate': { name: 'India Gate, Delhi', ll: [28.6129, 77.2295] },
  'terminal 1': { name: 'IGI Airport Terminal 1, Delhi', ll: [28.5621, 77.1187] },
  'airport': { name: 'IGI Airport T3, Delhi', ll: [28.5562, 77.0869] },
  'aerocity': { name: 'Delhi Aerocity', ll: [28.5488, 77.1209] },
  'hauz khas': { name: 'Hauz Khas Village, Delhi', ll: [28.5535, 77.1943] },
  'saket': { name: 'Select Citywalk, Saket', ll: [28.5285, 77.2193] },
  'sector 18': { name: 'Sector 18, Noida', ll: [28.5708, 77.3260] },
  'sector 101': { name: 'Sector 101, Noida', ll: [28.5543, 77.3863] },
  'new delhi railway': { name: 'New Delhi Railway Station', ll: [28.6429, 77.2219] },
  'kashmere gate': { name: 'Kashmere Gate ISBT, Delhi', ll: [28.6675, 77.2282] },
  'red fort': { name: 'Red Fort (Lal Quila), Delhi', ll: [28.6562, 77.2410] },
  'chandni chowk': { name: 'Chandni Chowk, Old Delhi', ll: [28.6506, 77.2303] },
  'khan market': { name: 'Khan Market, New Delhi', ll: [28.6001, 77.2270] },
  'sarojini': { name: 'Sarojini Nagar Market, Delhi', ll: [28.5746, 77.1947] },
  'lajpat nagar': { name: 'Lajpat Nagar Central Market, Delhi', ll: [28.5707, 77.2367] },
  'nehru place': { name: 'Nehru Place, New Delhi', ll: [28.5514, 77.2516] },
  'ambience mall': { name: 'Ambience Mall, Gurugram', ll: [28.5046, 77.0968] },
  'faridabad': { name: 'Escorts Mujesar, Faridabad', ll: [28.3702, 77.3148] },
  'ghaziabad': { name: 'Shaheed Sthal, Ghaziabad', ll: [28.6708, 77.4155] },
  'vaishali': { name: 'Vaishali, Ghaziabad', ll: [28.6499, 77.3397] },
  'expo mart': { name: 'India Expo Mart, Greater Noida', ll: [28.4628, 77.5008] }
};

// Dates where cab/auto prices usually rise. surge = extra multiplier.
export const FESTIVALS = [
  { date: '2026-11-08', name: 'Diwali', surge: 0.4 }, { date: '2026-12-25', name: 'Christmas', surge: 0.15 },
  { date: '2026-12-31', name: 'New Year\u2019s Eve', surge: 0.5 }, { date: '2027-01-26', name: 'Republic Day', surge: 0.2 },
  { date: '2027-03-22', name: 'Holi', surge: 0.15 }, { date: '2027-08-15', name: 'Independence Day', surge: 0.2 }
];