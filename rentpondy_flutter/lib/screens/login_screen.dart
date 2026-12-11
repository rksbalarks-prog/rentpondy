import 'dart:async';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:provider/provider.dart';
import 'package:rent_pondy_user/hub/pondy_hub.dart';
import 'package:rent_pondy_user/hub/pondy_pass.dart';

import '../constants/assets.dart';
import '../l10n/l10n_ext.dart';
import '../services/api_service.dart';
import '../services/otp_autofill.dart';
import '../state/app_state.dart';
import '../theme/app_colors.dart';
import '../widgets/country_codes.dart';
import '../widgets/language_toggle.dart';
import '../widgets/login_app_grid.dart';

/// Phone + OTP login. Ports the active Login.jsx flow: enter a mobile number,
/// receive an OTP, verify, then land on the home shell. India (+91) uses the
/// server's SMS OTP; any other country (owner, 11 Dec 2026) gets a Firebase
/// Phone Auth SMS and the server checks Firebase's token. Admin-whitelisted
/// Indian numbers skip OTP (direct-verified).
class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _phoneCtrl = TextEditingController();
  final _otpCtrl = TextEditingController();
  // Only for the field's focused look (green border + ring).
  final _phoneFocus = FocusNode();
  // The 6 OTP boxes are drawn over one hidden field (paste + auto read work).
  final _otpFocus = FocusNode();
  String? _otpError;

  static const _otpLen = 6;

  bool _otpSent = false;
  Country _country = kIndia;
  // Firebase Phone Auth (non-Indian numbers)
  String? _verificationId;
  int? _resendToken;
  bool get _intl => !_country.isIndia;
  bool _loading = false;
  int _timer = 30;
  Timer? _ticker;

  ApiService get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    void repaint() {
      if (mounted) setState(() {});
    }

    _phoneFocus.addListener(repaint);
    _otpFocus.addListener(repaint);
    _otpCtrl.addListener(repaint);
  }

  @override
  void dispose() {
    _phoneCtrl.dispose();
    _otpCtrl.dispose();
    _phoneFocus.dispose();
    _otpFocus.dispose();
    _ticker?.cancel();
    OtpAutofill.stop();
    super.dispose();
  }

  void _startTimer() {
    _timer = 30;
    _ticker?.cancel();
    _ticker = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) return;
      setState(() {
        if (_timer > 0) {
          _timer--;
        } else {
          t.cancel();
        }
      });
    });
  }

  void _toast(String msg, {bool error = false}) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(msg),
      backgroundColor: error ? AppColors.danger : AppColors.primary,
      behavior: SnackBarBehavior.floating,
    ));
  }

  Future<void> _sendOtp() async {
    final phone = _phoneCtrl.text.trim();
    if (_intl) {
      if (phone.length < _country.min || phone.length > _country.max) {
        _toast(
            context
                .trRead('login.invalidPhoneIntl')
                .replaceFirst('{n}', _country.min == _country.max
                    ? '${_country.min}'
                    : '${_country.min}-${_country.max}'),
            error: true);
        return;
      }
      return _sendFirebase(phone);
    }
    if (phone.length != 10) {
      _toast(context.trRead('login.invalidPhone'), error: true);
      return;
    }
    setState(() => _loading = true);
    try {
      // Admin-whitelisted numbers skip OTP entirely.
      if (await _api.isDirectVerified(phone)) {
        if (!mounted) return;
        await context.read<AppState>().login(phone);
        return; // AuthGate swaps to the home shell.
      }
      await _api.sendOtp(phone);
      if (!mounted) return;
      _otpCtrl.clear();
      setState(() {
        _otpSent = true;
        _loading = false;
        _otpError = null;
      });
      _startTimer();
      _autoRead();
      _toast(context.trRead('login.otpSentToast'));
    } catch (e) {
      if (!mounted) return;
      setState(() => _loading = false);
      _showFailure(e.toString());
    }
  }

  /// Non-Indian number: Firebase sends the SMS. On Android it may read the
  /// code by itself (verificationCompleted) and log straight in.
  Future<void> _sendFirebase(String phone, {bool resend = false}) async {
    setState(() => _loading = true);
    try {
      await FirebaseAuth.instance.verifyPhoneNumber(
        phoneNumber: '${_country.dial}$phone',
        forceResendingToken: resend ? _resendToken : null,
        timeout: const Duration(seconds: 60),
        verificationCompleted: (cred) => _finishFirebase(cred),
        verificationFailed: (e) {
          if (!mounted) return;
          setState(() => _loading = false);
          _showFailure(_firebaseError(e));
        },
        codeSent: (id, token) {
          if (!mounted) return;
          _verificationId = id;
          _resendToken = token;
          _otpCtrl.clear();
          setState(() {
            _otpSent = true;
            _loading = false;
            _otpError = null;
          });
          _startTimer();
          _toast(context.trRead(resend ? 'login.otpResent' : 'login.otpSentToast'));
        },
        codeAutoRetrievalTimeout: (id) => _verificationId = id,
      );
    } catch (e) {
      if (!mounted) return;
      setState(() => _loading = false);
      _showFailure(e.toString());
    }
  }

  String _firebaseError(FirebaseAuthException e) {
    switch (e.code) {
      case 'invalid-phone-number':
        return context.trRead('login.invalidPhoneIntl').replaceFirst(
            '{n}', _country.min == _country.max
                ? '${_country.min}'
                : '${_country.min}-${_country.max}');
      case 'too-many-requests':
      case 'quota-exceeded':
        return context.trRead('login.tooMany');
      case 'invalid-verification-code':
      case 'invalid-verification-id':
        return 'Invalid OTP';
      case 'session-expired':
        return context.trRead('login.codeExpired');
    }
    return e.message ?? e.code;
  }

  /// Firebase has proved the number: the server checks its token and logs
  /// the number in (no Pondy Pass for non-Indian numbers).
  Future<void> _finishFirebase(PhoneAuthCredential cred) async {
    if (!mounted) return;
    setState(() {
      _loading = true;
      _otpError = null;
    });
    final auth = FirebaseAuth.instance;
    try {
      final user = (await auth.signInWithCredential(cred)).user;
      final token = await user?.getIdToken();
      if (token == null) throw 'Login failed. Please try again.';
      final phone = _phoneCtrl.text.trim();
      await _api.firebaseLogin(token, phone, _country.dial);
      if (!mounted) return;
      await context.read<AppState>().login(phone, countryCode: _country.dial);
    } on FirebaseAuthException catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _otpError = _firebaseError(e);
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _otpError = e.toString();
      });
    } finally {
      // The app keeps its own login; Firebase only proved the number.
      try {
        await auth.signOut();
      } catch (_) {}
    }
  }

  /// OTP auto read (Android): the SMS code fills the box and verifies itself.
  void _autoRead() {
    OtpAutofill.listen((code) {
      if (!mounted || !_otpSent || _loading) return;
      _otpCtrl.text = code;
      _verifyOtp();
    });
  }

  Future<void> _verifyOtp() async {
    final otp = _otpCtrl.text.trim();
    if (otp.length != _otpLen) {
      setState(() => _otpError = context.trRead('login.otpIncomplete'));
      _otpFocus.requestFocus();
      return;
    }
    if (_intl) {
      final id = _verificationId;
      if (id == null) {
        setState(() => _otpError = context.trRead('login.codeExpired'));
        return;
      }
      return _finishFirebase(
          PhoneAuthProvider.credential(verificationId: id, smsCode: otp));
    }
    setState(() {
      _loading = true;
      _otpError = null;
    });
    try {
      final phone = _phoneCtrl.text.trim();
      final ticket = await _api.verifyOtp(phone, otp);
      if (!mounted) return;
      await context.read<AppState>().login(phone);
      // Pondy Pass: the same number logs in to Pondy Property and Pondy Job.
      await PondyPass.save(ticket, phone);
    } catch (e) {
      if (!mounted) return;
      // Wrong / expired code: shown under the boxes, not in a pop-up.
      setState(() {
        _loading = false;
        _otpError = e.toString();
      });
    }
  }

  /// Back to the number page (back arrow, Edit chip, phone Back button).
  void _backToPhone() {
    OtpAutofill.stop();
    _otpFocus.unfocus();
    setState(() {
      _otpSent = false;
      _otpError = null;
    });
  }

  Future<void> _resend() async {
    if (_timer > 0) return;
    if (_intl) return _sendFirebase(_phoneCtrl.text.trim(), resend: true);
    try {
      await _api.sendOtp(_phoneCtrl.text.trim());
      if (!mounted) return;
      _otpCtrl.clear();
      setState(() => _otpError = null);
      _startTimer();
      _autoRead();
      _toast(context.trRead('login.otpResent'));
    } catch (e) {
      if (!mounted) return;
      _showFailure(e.toString());
    }
  }

  void _showFailure(String message) {
    final failedTitle = context.trRead('login.failed');
    final tryAgain = context.trRead('login.tryAgain');
    showDialog(
      context: context,
      builder: (_) => Dialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
        child: Padding(
          padding: const EdgeInsets.all(30),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Text('❌', style: TextStyle(fontSize: 48)),
              const SizedBox(height: 16),
              Text(failedTitle,
                  style: const TextStyle(
                      color: AppColors.primary,
                      fontWeight: FontWeight.w700,
                      fontSize: 20)),
              const SizedBox(height: 12),
              Text(message,
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: AppColors.textGrey)),
              const SizedBox(height: 20),
              ElevatedButton(
                onPressed: () => Navigator.pop(context),
                child: Text(tryAgain),
              ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      // On the code page the phone's Back button returns to the number page.
      canPop: !_otpSent,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop && _otpSent) _backToPhone();
      },
      child: Scaffold(
        backgroundColor: _LoginLook.scrim,
        body: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 470),
            child: _otpSent ? _buildOtpView() : _buildPhoneView(),
          ),
        ),
      ),
    );
  }

  /// Promenade photo + readability scrim (dark top and bottom, lighter
  /// middle), with [children] laid out top / middle / bottom over it.
  Widget _onPhoto(List<double> scrim, List<Widget> children) {
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Stack(
        fit: StackFit.expand,
        children: [
          Image.asset(Assets.loginPromenade,
              fit: BoxFit.cover, alignment: Alignment.center),
          DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  for (final a in scrim) _LoginLook.scrim.withValues(alpha: a),
                ],
              ),
            ),
          ),
          SafeArea(
            child: LayoutBuilder(
              builder: (context, box) => SingleChildScrollView(
                padding: const EdgeInsets.symmetric(horizontal: 20),
                child: ConstrainedBox(
                  constraints: BoxConstraints(minHeight: box.maxHeight),
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: children,
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  // ---- Phone entry (design of 9 Dec 2026: promenade photo + white card) ----
  Widget _buildPhoneView() {
    return _onPhoto(const [0.75, 0.30, 0.80], [
      _header(),
      Padding(
        padding: const EdgeInsets.symmetric(vertical: 16),
        child: _loginCard(),
      ),
      _footer(),
    ]);
  }

  Widget _header() {
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(context.tr('login.welcomeBack'),
                        style: GoogleFonts.instrumentSans(
                            color: Colors.white,
                            fontSize: 28,
                            height: 34 / 28,
                            letterSpacing: -0.4,
                            fontWeight: FontWeight.w700)),
                    const SizedBox(height: 2),
                    Text(context.tr('login.loginToContinue'),
                        style: GoogleFonts.alata(
                            color: Colors.white.withValues(alpha: 0.95),
                            fontSize: 14,
                            height: 20 / 14)),
                  ],
                ),
              ),
              const SizedBox(width: 16),
              // EN | த on a frosted dark pill
              Container(
                padding: const EdgeInsets.all(3),
                decoration: BoxDecoration(
                  color: _LoginLook.scrim.withValues(alpha: 0.6),
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(color: Colors.white.withValues(alpha: 0.25)),
                ),
                child: const LanguageToggle(onSurface: true, height: 30),
              ),
            ],
          ),
          const SizedBox(height: 16),
          // Rent | Property | Jobs | Matrimony - the other Pondy apps open
          // inside this one even before signing in here (lib/hub/).
          LoginAppGrid(
            current: PondyApp.rent,
            base: context.watch<AppState>().activeBase,
          ),
        ],
      ),
    );
  }

  Widget _loginCard() {
    return Container(
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(24),
        border: Border.all(color: Colors.white.withValues(alpha: 0.8)),
        boxShadow: const [
          BoxShadow(
              color: Color(0x59000000), blurRadius: 50, offset: Offset(0, 25)),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Brand band
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 16),
            decoration: BoxDecoration(
              color: _LoginLook.greenSoft,
              border: Border(
                  bottom: BorderSide(
                      color: _LoginLook.green.withValues(alpha: 0.2))),
            ),
            child: Row(
              children: [
                Container(
                  width: 48,
                  height: 48,
                  padding: const EdgeInsets.all(4),
                  decoration: BoxDecoration(
                    color: Colors.white,
                    borderRadius: BorderRadius.circular(14),
                    boxShadow: const [
                      BoxShadow(
                          color: Color(0x14000000),
                          blurRadius: 2,
                          offset: Offset(0, 1)),
                    ],
                  ),
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(10),
                    child: Image.asset(Assets.logo, fit: BoxFit.contain),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Rent Pondy',
                          style: GoogleFonts.instrumentSans(
                              color: _LoginLook.greenInk,
                              fontSize: 20,
                              height: 26 / 20,
                              letterSpacing: -0.2,
                              fontWeight: FontWeight.w700)),
                      Text(context.tr('login.tagline'),
                          style: GoogleFonts.alata(
                              color: _LoginLook.greenInk.withValues(alpha: 0.9),
                              fontSize: 14,
                              height: 20 / 14)),
                    ],
                  ),
                ),
              ],
            ),
          ),
          // Form
          Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(context.tr('login.cardTitle'),
                    style: GoogleFonts.instrumentSans(
                        color: _LoginLook.ink,
                        fontSize: 20,
                        height: 26 / 20,
                        letterSpacing: -0.2,
                        fontWeight: FontWeight.w700)),
                const SizedBox(height: 4),
                Text(context.tr('login.cardSub'),
                    style: GoogleFonts.alata(
                        color: _LoginLook.inkSoft, fontSize: 14, height: 20 / 14)),
                const SizedBox(height: 16),
                Text(context.tr('login.mobileLabel'),
                    style: GoogleFonts.instrumentSans(
                        color: _LoginLook.ink,
                        fontSize: 12,
                        height: 16 / 12,
                        letterSpacing: 0.1,
                        fontWeight: FontWeight.w600)),
                const SizedBox(height: 6),
                _phoneField(),
                const SizedBox(height: 16),
                _loginButton(),
                const SizedBox(height: 16),
                Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    const Icon(Icons.verified_user,
                        size: 16, color: _LoginLook.greenDark),
                    const SizedBox(width: 6),
                    Flexible(
                      child: Text(context.tr('login.safe'),
                          style: GoogleFonts.instrumentSans(
                              color: _LoginLook.inkSoft,
                              fontSize: 12,
                              height: 16 / 12,
                              letterSpacing: 0.1,
                              fontWeight: FontWeight.w600)),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  /// Searchable country list (India first). Changing country clears a number
  /// that no longer fits.
  Future<void> _pickCountry() async {
    FocusScope.of(context).unfocus();
    final picked = await showModalBottomSheet<Country>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (_) => _CountrySheet(current: _country),
    );
    if (picked == null || !mounted || picked.dial == _country.dial) return;
    setState(() {
      _country = picked;
      if (_phoneCtrl.text.length > picked.max) _phoneCtrl.clear();
    });
    _phoneFocus.requestFocus();
  }

  Widget _phoneField() {
    final focused = _phoneFocus.hasFocus;
    return AnimatedContainer(
      duration: const Duration(milliseconds: 120),
      curve: Curves.easeOut,
      constraints: const BoxConstraints(minHeight: 56),
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: focused ? Colors.white : _LoginLook.fieldBg,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
            color: focused ? _LoginLook.green : _LoginLook.outline),
        boxShadow: focused
            ? [
                BoxShadow(
                    color: _LoginLook.green.withValues(alpha: 0.2),
                    spreadRadius: 2),
              ]
            : const [],
      ),
      child: IntrinsicHeight(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Material(
              color: _LoginLook.prefixBg,
              child: InkWell(
                onTap: _loading ? null : _pickCountry,
                child: Container(
                  padding: const EdgeInsets.only(left: 12, right: 6),
                  decoration: const BoxDecoration(
                    border:
                        Border(right: BorderSide(color: _LoginLook.outline)),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (_country.isIndia)
                        const _IndiaFlag()
                      else
                        Text(_country.flag,
                            style: const TextStyle(fontSize: 18)),
                      const SizedBox(width: 8),
                      Text(_country.dial,
                          style: GoogleFonts.splineSansMono(
                              color: _LoginLook.ink,
                              fontSize: 16,
                              letterSpacing: 0.5,
                              fontWeight: FontWeight.w500)),
                      const Icon(Icons.arrow_drop_down,
                          color: _LoginLook.inkSoft, size: 20),
                    ],
                  ),
                ),
              ),
            ),
            Expanded(
              child: Center(
                child: TextField(
                  controller: _phoneCtrl,
                  focusNode: _phoneFocus,
                  keyboardType: TextInputType.phone,
                  inputFormatters: [
                    FilteringTextInputFormatter.digitsOnly,
                    LengthLimitingTextInputFormatter(_country.max),
                  ],
                  style: GoogleFonts.splineSansMono(
                      color: _LoginLook.ink,
                      fontSize: 16,
                      letterSpacing: 0.5,
                      fontWeight: FontWeight.w500),
                  decoration: InputDecoration(
                    isDense: true,
                    filled: false,
                    border: InputBorder.none,
                    enabledBorder: InputBorder.none,
                    focusedBorder: InputBorder.none,
                    contentPadding: const EdgeInsets.symmetric(
                        horizontal: 14, vertical: 12),
                    hintText: _country.isIndia
                        ? context.tr('login.mobileHint')
                        : context.tr('login.mobileHintIntl'),
                    hintStyle: GoogleFonts.alata(
                        color: _LoginLook.inkSoft, fontSize: 14),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _loginButton() {
    return SizedBox(
      height: 52,
      child: ElevatedButton(
        onPressed: _loading ? null : _sendOtp,
        style: ElevatedButton.styleFrom(
          backgroundColor: _LoginLook.greenDark,
          foregroundColor: Colors.white,
          disabledBackgroundColor: _LoginLook.greenDark.withValues(alpha: 0.6),
          disabledForegroundColor: Colors.white,
          elevation: 6,
          shadowColor: _LoginLook.greenDark.withValues(alpha: 0.5),
          shape:
              RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
          padding: const EdgeInsets.symmetric(horizontal: 24),
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Flexible(
              child: Text(
                _loading
                    ? context.tr('login.loggingIn')
                    : context.tr('login.loginBtn'),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: GoogleFonts.instrumentSans(
                    fontSize: 15,
                    letterSpacing: 1.5,
                    fontWeight: FontWeight.w600),
              ),
            ),
            if (!_loading) ...[
              const SizedBox(width: 8),
              const Icon(Icons.arrow_forward, size: 20),
            ],
          ],
        ),
      ),
    );
  }

  Widget _footer() {
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Container(
        constraints: const BoxConstraints(minHeight: 44),
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(999),
          border: Border.all(color: Colors.white.withValues(alpha: 0.8)),
          boxShadow: const [
            BoxShadow(
                color: Color(0x33000000), blurRadius: 15, offset: Offset(0, 8)),
          ],
        ),
        child: Text.rich(
          TextSpan(
            text: '${context.tr('login.editOrAdd').trim()}  ',
            style: GoogleFonts.alata(
                color: _LoginLook.inkSoft, fontSize: 14, height: 20 / 14),
            children: [
              TextSpan(
                text: 'Rent Pondy',
                style: GoogleFonts.instrumentSans(
                    color: _LoginLook.greenDark,
                    fontSize: 16,
                    fontWeight: FontWeight.w600),
              ),
            ],
          ),
          textAlign: TextAlign.center,
        ),
      ),
    );
  }

  // ---- OTP entry (design of 10 Dec 2026: same photo, white code card) ----
  Widget _buildOtpView() {
    return _onPhoto(const [0.80, 0.45, 0.85], [
      _otpHeader(),
      Padding(
        padding: const EdgeInsets.symmetric(vertical: 16),
        child: _otpCard(),
      ),
      const SizedBox(height: 12),
    ]);
  }

  Widget _otpHeader() {
    final phone = _phoneCtrl.text.trim();
    final shown = _country.isIndia && phone.length == 10
        ? '${phone.substring(0, 5)} ${phone.substring(5)}'
        : phone;
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              // Back to the number page
              Semantics(
                button: true,
                label: context.tr('login.backToLogin'),
                child: Material(
                  color: _LoginLook.scrim.withValues(alpha: 0.6),
                  shape: CircleBorder(
                      side: BorderSide(
                          color: Colors.white.withValues(alpha: 0.25))),
                  clipBehavior: Clip.antiAlias,
                  child: InkWell(
                    onTap: _loading ? null : _backToPhone,
                    child: const SizedBox(
                      width: 44,
                      height: 44,
                      child: Icon(Icons.arrow_back,
                          color: Colors.white, size: 20),
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              // Compact brand pill
              Expanded(
                child: Center(
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                        horizontal: 12, vertical: 6),
                    decoration: BoxDecoration(
                      color: Colors.white,
                      borderRadius: BorderRadius.circular(999),
                      border: Border.all(
                          color: Colors.white.withValues(alpha: 0.8)),
                      boxShadow: const [
                        BoxShadow(
                            color: Color(0x26000000),
                            blurRadius: 6,
                            offset: Offset(0, 3)),
                      ],
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        ClipRRect(
                          borderRadius: BorderRadius.circular(5),
                          child: Image.asset(Assets.logo,
                              width: 20, height: 20, fit: BoxFit.contain),
                        ),
                        const SizedBox(width: 8),
                        Text.rich(
                          TextSpan(
                            text: 'Rent ',
                            style: GoogleFonts.instrumentSans(
                                color: _LoginLook.ink,
                                fontSize: 15,
                                height: 20 / 15,
                                letterSpacing: 0.2,
                                fontWeight: FontWeight.w600),
                            children: const [
                              TextSpan(
                                  text: 'Pondy',
                                  style:
                                      TextStyle(color: _LoginLook.greenDark)),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              // EN | த on a frosted dark pill
              Container(
                padding: const EdgeInsets.all(3),
                decoration: BoxDecoration(
                  color: _LoginLook.scrim.withValues(alpha: 0.6),
                  borderRadius: BorderRadius.circular(999),
                  border:
                      Border.all(color: Colors.white.withValues(alpha: 0.25)),
                ),
                child: const LanguageToggle(onSurface: true, height: 30),
              ),
            ],
          ),
          const SizedBox(height: 24),
          Text(context.tr('login.verifyTitle'),
              style: GoogleFonts.instrumentSans(
                  color: Colors.white,
                  fontSize: 28,
                  height: 34 / 28,
                  letterSpacing: -0.4,
                  fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          Wrap(
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 6,
            runSpacing: 4,
            children: [
              Text.rich(
                TextSpan(
                  text: '${context.tr('login.codeSentTo')} ',
                  style: GoogleFonts.alata(
                      color: Colors.white.withValues(alpha: 0.95),
                      fontSize: 14,
                      height: 20 / 14),
                  children: [
                    TextSpan(
                      text: '${_country.dial} $shown',
                      style: GoogleFonts.splineSansMono(
                          color: Colors.white,
                          fontSize: 14,
                          fontWeight: FontWeight.w500),
                    ),
                  ],
                ),
              ),
              // Edit chip
              Material(
                color: _LoginLook.scrim.withValues(alpha: 0.65),
                shape: StadiumBorder(
                    side: BorderSide(
                        color: Colors.white.withValues(alpha: 0.25))),
                clipBehavior: Clip.antiAlias,
                child: InkWell(
                  onTap: _loading ? null : _backToPhone,
                  child: Padding(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
                    child: Text(context.tr('login.edit'),
                        style: GoogleFonts.instrumentSans(
                            color: _LoginLook.greenBright,
                            fontSize: 12,
                            height: 16 / 12,
                            letterSpacing: 0.2,
                            fontWeight: FontWeight.w600)),
                  ),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _otpCard() {
    final label = GoogleFonts.instrumentSans(
        fontSize: 12,
        height: 16 / 12,
        letterSpacing: 0.1,
        fontWeight: FontWeight.w600);
    final resendLabel = _timer > 0
        ? context
            .tr('login.resendInShort')
            .replaceFirst('{t}', '0:${_timer.toString().padLeft(2, '0')}')
        : context.tr('login.resendShort');
    return Container(
      padding: const EdgeInsets.all(24),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(24),
        border: Border.all(color: Colors.white.withValues(alpha: 0.8)),
        boxShadow: const [
          BoxShadow(
              color: Color(0x59000000), blurRadius: 50, offset: Offset(0, 25)),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(context.tr('login.otpCardTitle'),
              style: GoogleFonts.instrumentSans(
                  color: _LoginLook.ink,
                  fontSize: 20,
                  height: 26 / 20,
                  letterSpacing: -0.2,
                  fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          Text(context.tr('login.otpCardSub'),
              style: GoogleFonts.alata(
                  color: _LoginLook.inkSoft, fontSize: 14, height: 20 / 14)),
          const SizedBox(height: 24),
          _otpBoxes(),
          if (_otpError != null) ...[
            const SizedBox(height: 8),
            Text(_otpError!,
                style: GoogleFonts.alata(
                    color: _LoginLook.error, fontSize: 14, height: 20 / 14)),
          ],
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: Text(context.tr('login.noCode'),
                    style: GoogleFonts.alata(
                        color: _LoginLook.inkSoft,
                        fontSize: 14,
                        height: 20 / 14)),
              ),
              TextButton(
                onPressed: _timer > 0 || _loading ? null : _resend,
                style: TextButton.styleFrom(
                  foregroundColor: _LoginLook.greenDark,
                  disabledForegroundColor: _LoginLook.greenDark,
                  padding:
                      const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                  minimumSize: const Size(0, 36),
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
                child: Text(resendLabel,
                    style: label.copyWith(
                        fontFeatures: const [FontFeature.tabularFigures()])),
              ),
            ],
          ),
          const SizedBox(height: 24),
          _verifyButton(),
          const SizedBox(height: 24),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              const Icon(Icons.verified_user,
                  size: 16, color: _LoginLook.greenDark),
              const SizedBox(width: 6),
              Flexible(
                child: Text(context.tr('login.safe'),
                    style: label.copyWith(color: _LoginLook.inkSoft)),
              ),
            ],
          ),
        ],
      ),
    );
  }

  /// Six code boxes over one invisible field: typing, paste, Backspace and
  /// the SMS auto read all go through [_otpCtrl].
  Widget _otpBoxes() {
    final code = _otpCtrl.text;
    final focused = _otpFocus.hasFocus;
    final active = code.length.clamp(0, _otpLen - 1);
    return Semantics(
      label: context.tr('login.otpCardTitle'),
      child: SizedBox(
        height: 56,
        child: Stack(
          children: [
            Row(
              children: [
                for (var i = 0; i < _otpLen; i++) ...[
                  if (i > 0) const SizedBox(width: 8),
                  Expanded(
                    child: _otpBox(
                      i < code.length ? code[i] : null,
                      focused && i == active,
                    ),
                  ),
                ],
              ],
            ),
            Positioned.fill(
              child: Opacity(
                opacity: 0,
                child: TextField(
                  controller: _otpCtrl,
                  focusNode: _otpFocus,
                  autofocus: true,
                  showCursor: false,
                  keyboardType: TextInputType.number,
                  autofillHints: const [AutofillHints.oneTimeCode],
                  inputFormatters: [
                    FilteringTextInputFormatter.digitsOnly,
                    LengthLimitingTextInputFormatter(_otpLen),
                  ],
                  decoration: const InputDecoration.collapsed(hintText: ''),
                  onChanged: (v) {
                    if (_otpError != null) setState(() => _otpError = null);
                    // All six typed: check it straight away.
                    if (v.length == _otpLen && !_loading) _verifyOtp();
                  },
                  onSubmitted: (_) => _verifyOtp(),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _otpBox(String? digit, bool active) {
    final err = _otpError != null && !active;
    return AnimatedContainer(
      duration: const Duration(milliseconds: 120),
      curve: Curves.easeOut,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: active ? Colors.white : _LoginLook.fieldBg,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
            color: active
                ? _LoginLook.green
                : err
                    ? _LoginLook.error.withValues(alpha: 0.5)
                    : _LoginLook.outline),
        boxShadow: active
            ? [
                BoxShadow(
                    color: _LoginLook.green.withValues(alpha: 0.22),
                    spreadRadius: 2),
              ]
            : const [],
      ),
      child: Text(
        digit ?? '•',
        style: GoogleFonts.splineSansMono(
            color: digit == null ? _LoginLook.inkSoft : _LoginLook.ink,
            fontSize: 20,
            height: 26 / 20,
            fontWeight: FontWeight.w500),
      ),
    );
  }

  Widget _verifyButton() {
    return SizedBox(
      height: 52,
      child: ElevatedButton(
        onPressed: _loading ? null : _verifyOtp,
        style: ElevatedButton.styleFrom(
          backgroundColor: _LoginLook.greenDark,
          foregroundColor: Colors.white,
          disabledBackgroundColor: _LoginLook.greenDark.withValues(alpha: 0.6),
          disabledForegroundColor: Colors.white,
          elevation: 6,
          shadowColor: _LoginLook.greenDark.withValues(alpha: 0.5),
          shape:
              RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
          padding: const EdgeInsets.symmetric(horizontal: 24),
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Flexible(
              child: Text(
                _loading
                    ? context.tr('login.verifying')
                    : context.tr('login.verifyContinue'),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: GoogleFonts.instrumentSans(
                    fontSize: 15,
                    letterSpacing: 1.5,
                    fontWeight: FontWeight.w600),
              ),
            ),
            const SizedBox(width: 8),
            _loading
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(
                        strokeWidth: 2, color: Colors.white))
                : const Icon(Icons.check_circle, size: 20),
          ],
        ),
      ),
    );
  }
}

/// Colours of the login design (9 Dec 2026).
class _LoginLook {
  static const scrim = Color(0xFF0B1117);
  static const green = Color(0xFF00A651);
  static const greenBright = Color(0xFF5ADF82);
  static const error = Color(0xFFBA1A1A);
  static const greenDark = Color(0xFF008443);
  static const greenSoft = Color(0xFFE6F5EC);
  static const greenInk = Color(0xFF003917);
  static const ink = Color(0xFF171923);
  static const inkSoft = Color(0xFF727684);
  static const outline = Color(0xFFD5DCE0);
  static const fieldBg = Color(0xFFF7F9F8);
  static const prefixBg = Color(0xFFEFF3F0);
}

class _CountrySheet extends StatefulWidget {
  const _CountrySheet({required this.current});
  final Country current;

  @override
  State<_CountrySheet> createState() => _CountrySheetState();
}

class _CountrySheetState extends State<_CountrySheet> {
  String _q = '';

  @override
  Widget build(BuildContext context) {
    final q = _q.trim().toLowerCase();
    final list = q.isEmpty
        ? kCountries
        : kCountries
            .where((c) =>
                c.name.toLowerCase().contains(q) ||
                c.dial.contains(q) ||
                c.iso.toLowerCase() == q)
            .toList();
    return SafeArea(
      child: Padding(
        padding:
            EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
        child: SizedBox(
          height: MediaQuery.of(context).size.height * 0.75,
          child: Column(
            children: [
              const SizedBox(height: 10),
              Container(
                width: 40,
                height: 4,
                decoration: BoxDecoration(
                    color: _LoginLook.outline,
                    borderRadius: BorderRadius.circular(2)),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 14, 16, 8),
                child: TextField(
                  autofocus: false,
                  onChanged: (v) => setState(() => _q = v),
                  decoration: InputDecoration(
                    hintText: context.tr('login.searchCountry'),
                    prefixIcon: const Icon(Icons.search),
                    isDense: true,
                    filled: true,
                    fillColor: _LoginLook.fieldBg,
                    border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide:
                            const BorderSide(color: _LoginLook.outline)),
                  ),
                ),
              ),
              Expanded(
                child: ListView.builder(
                  itemCount: list.length,
                  itemBuilder: (_, i) {
                    final c = list[i];
                    final sel = c.dial == widget.current.dial &&
                        c.iso == widget.current.iso;
                    return ListTile(
                      leading: c.isIndia
                          ? const _IndiaFlag()
                          : Text(c.flag, style: const TextStyle(fontSize: 22)),
                      title: Text(c.name,
                          style: GoogleFonts.alata(
                              color: _LoginLook.ink, fontSize: 15)),
                      trailing: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(c.dial,
                              style: GoogleFonts.splineSansMono(
                                  color: _LoginLook.inkSoft, fontSize: 14)),
                          if (sel) ...[
                            const SizedBox(width: 8),
                            const Icon(Icons.check_circle,
                                color: _LoginLook.green, size: 20),
                          ],
                        ],
                      ),
                      onTap: () => Navigator.of(context).pop(c),
                    );
                  },
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Small Indian flag for the +91 box.
class _IndiaFlag extends StatelessWidget {
  const _IndiaFlag();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 24,
      height: 16,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(2),
        boxShadow: const [
          BoxShadow(color: Color(0x22000000), blurRadius: 1, offset: Offset(0, 1)),
        ],
      ),
      child: Stack(
        alignment: Alignment.center,
        children: [
          Column(children: const [
            Expanded(child: ColoredBox(color: Color(0xFFFF9933), child: SizedBox.expand())),
            Expanded(child: ColoredBox(color: Colors.white, child: SizedBox.expand())),
            Expanded(child: ColoredBox(color: Color(0xFF138808), child: SizedBox.expand())),
          ]),
          Container(
            width: 4,
            height: 4,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              border: Border.all(color: const Color(0xFF000080), width: 0.6),
            ),
          ),
        ],
      ),
    );
  }
}
