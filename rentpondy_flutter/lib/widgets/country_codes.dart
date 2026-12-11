// Country codes for the login page (owner, 11 Dec 2026: "make it
// international"). India stays the default and keeps its SMS OTP; any other
// country logs in with a Firebase SMS code (screens/login_screen.dart).

class Country {
  const Country(this.name, this.iso, this.dial, this.min, this.max);

  final String name;

  /// ISO 3166 code, for the flag.
  final String iso;

  /// "+971"
  final String dial;

  /// Mobile number digits without the country code (no leading 0).
  final int min;
  final int max;

  bool get isIndia => dial == '+91';

  /// The flag emoji from the ISO code (regional indicator letters).
  String get flag => String.fromCharCodes(
      iso.toUpperCase().codeUnits.map((c) => 0x1F1E6 + c - 65));
}

const Country kIndia = Country('India', 'IN', '+91', 10, 10);

/// India first, then the countries Pondicherry people most often live or
/// work in, then the rest alphabetically.
const List<Country> kCountries = [
  kIndia,
  Country('United Arab Emirates', 'AE', '+971', 9, 9),
  Country('Saudi Arabia', 'SA', '+966', 9, 9),
  Country('Qatar', 'QA', '+974', 8, 8),
  Country('Kuwait', 'KW', '+965', 8, 8),
  Country('Oman', 'OM', '+968', 8, 8),
  Country('Bahrain', 'BH', '+973', 8, 8),
  Country('Singapore', 'SG', '+65', 8, 8),
  Country('Malaysia', 'MY', '+60', 9, 10),
  Country('France', 'FR', '+33', 9, 9),
  Country('United States', 'US', '+1', 10, 10),
  Country('Canada', 'CA', '+1', 10, 10),
  Country('United Kingdom', 'GB', '+44', 10, 10),
  Country('Australia', 'AU', '+61', 9, 9),
  Country('Sri Lanka', 'LK', '+94', 9, 9),
  Country('Austria', 'AT', '+43', 10, 13),
  Country('Bangladesh', 'BD', '+880', 10, 10),
  Country('Belgium', 'BE', '+32', 9, 9),
  Country('Brazil', 'BR', '+55', 10, 11),
  Country('China', 'CN', '+86', 11, 11),
  Country('Denmark', 'DK', '+45', 8, 8),
  Country('Germany', 'DE', '+49', 10, 11),
  Country('Hong Kong', 'HK', '+852', 8, 8),
  Country('Indonesia', 'ID', '+62', 9, 12),
  Country('Ireland', 'IE', '+353', 9, 9),
  Country('Italy', 'IT', '+39', 9, 10),
  Country('Japan', 'JP', '+81', 10, 10),
  Country('Maldives', 'MV', '+960', 7, 7),
  Country('Mauritius', 'MU', '+230', 8, 8),
  Country('Nepal', 'NP', '+977', 10, 10),
  Country('Netherlands', 'NL', '+31', 9, 9),
  Country('New Zealand', 'NZ', '+64', 8, 10),
  Country('Norway', 'NO', '+47', 8, 8),
  Country('Philippines', 'PH', '+63', 10, 10),
  Country('Reunion (France)', 'RE', '+262', 9, 9),
  Country('Russia', 'RU', '+7', 10, 10),
  Country('South Africa', 'ZA', '+27', 9, 9),
  Country('South Korea', 'KR', '+82', 9, 10),
  Country('Spain', 'ES', '+34', 9, 9),
  Country('Sweden', 'SE', '+46', 7, 9),
  Country('Switzerland', 'CH', '+41', 9, 9),
  Country('Thailand', 'TH', '+66', 9, 9),
  Country('Vietnam', 'VN', '+84', 9, 10),
];
