import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:provider/provider.dart';

import '../constants/assets.dart';
import '../l10n/l10n_ext.dart';
import '../services/api_service.dart';
import '../services/otp_autofill.dart';
import '../state/app_state.dart';
import '../theme/app_colors.dart';
import '../widgets/language_toggle.dart';

/// Phone + OTP login. Ports the active Login.jsx flow: enter a mobile number,
/// receive an OTP (India / +91 flow), verify, then land on the home shell.
/// Admin-whitelisted numbers skip OTP (direct-verified).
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

  bool _otpSent = false;
  bool _loading = false;
  int _timer = 30;
  Timer? _ticker;

  ApiService get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _phoneFocus.addListener(() {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _phoneCtrl.dispose();
    _otpCtrl.dispose();
    _phoneFocus.dispose();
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
      setState(() {
        _otpSent = true;
        _loading = false;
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
    if (otp.isEmpty) {
      _toast(context.trRead('login.enterOtpErr'), error: true);
      return;
    }
    setState(() => _loading = true);
    try {
      await _api.verifyOtp(_phoneCtrl.text.trim(), otp);
      if (!mounted) return;
      await context.read<AppState>().login(_phoneCtrl.text.trim());
    } catch (e) {
      if (!mounted) return;
      setState(() => _loading = false);
      _showFailure(e.toString());
    }
  }

  Future<void> _resend() async {
    if (_timer > 0) return;
    try {
      await _api.sendOtp(_phoneCtrl.text.trim());
      if (!mounted) return;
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
    return Scaffold(
      backgroundColor: _LoginLook.scrim,
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 470),
          child: _otpSent ? _buildOtpView() : _buildPhoneView(),
        ),
      ),
    );
  }

  // ---- Phone entry (design of 9 Dec 2026: promenade photo + white card) ----
  Widget _buildPhoneView() {
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Stack(
        fit: StackFit.expand,
        children: [
          Image.asset(Assets.loginPromenade,
              fit: BoxFit.cover, alignment: Alignment.center),
          // Readability scrim: dark top and bottom, lighter middle.
          DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  _LoginLook.scrim.withValues(alpha: 0.75),
                  _LoginLook.scrim.withValues(alpha: 0.30),
                  _LoginLook.scrim.withValues(alpha: 0.80),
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
                    children: [
                      _header(),
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 16),
                        child: _loginCard(),
                      ),
                      _footer(),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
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
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14),
              decoration: const BoxDecoration(
                color: _LoginLook.prefixBg,
                border: Border(right: BorderSide(color: _LoginLook.outline)),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const _IndiaFlag(),
                  const SizedBox(width: 8),
                  Text('+91',
                      style: GoogleFonts.splineSansMono(
                          color: _LoginLook.ink,
                          fontSize: 16,
                          letterSpacing: 0.5,
                          fontWeight: FontWeight.w500)),
                ],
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
                    LengthLimitingTextInputFormatter(10),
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
                    hintText: context.tr('login.mobileHint'),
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

  // ---- OTP entry ----
  Widget _buildOtpView() {
    return Container(
      color: Colors.white,
      child: SafeArea(
        child: SingleChildScrollView(
          child: Column(
            children: [
              Container(
                height: 260,
                width: double.infinity,
                color: const Color(0xFFFEFF7F),
                child: Image.asset(Assets.otpBanner, fit: BoxFit.cover),
              ),
              const SizedBox(height: 12),
              Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Text('${context.tr('login.loginNumber')} ${_phoneCtrl.text}',
                      style: const TextStyle(color: AppColors.orangeRed)),
                  IconButton(
                    onPressed: () {
                      OtpAutofill.stop();
                      setState(() => _otpSent = false);
                    },
                    icon: const Icon(Icons.edit,
                        color: AppColors.primary, size: 22),
                  ),
                ],
              ),
              Text(context.tr('login.otpSentMobile'),
                  style: const TextStyle(color: Colors.grey)),
              const SizedBox(height: 24),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 40),
                child: TextField(
                  controller: _otpCtrl,
                  keyboardType: TextInputType.number,
                  autofillHints: const [AutofillHints.oneTimeCode],
                  textAlign: TextAlign.center,
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  style: const TextStyle(
                      fontWeight: FontWeight.bold,
                      color: Color(0xFF474747),
                      fontSize: 18,
                      letterSpacing: 4),
                  decoration: InputDecoration(
                    hintText: context.tr('login.enterOtp'),
                    hintStyle: const TextStyle(
                        color: Colors.grey, letterSpacing: 0, fontSize: 15),
                    enabledBorder: const UnderlineInputBorder(
                        borderSide: BorderSide(color: Color(0xFF474747))),
                  ),
                ),
              ),
              const SizedBox(height: 16),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 40),
                child: SizedBox(
                  width: double.infinity,
                  height: 46,
                  child: ElevatedButton(
                    onPressed: _loading ? null : _verifyOtp,
                    style: ElevatedButton.styleFrom(
                      backgroundColor:
                          _loading ? Colors.grey : AppColors.primary,
                    ),
                    child: Text(
                        _loading
                            ? context.tr('login.verifying')
                            : context.tr('login.verifyOtp'),
                        style: const TextStyle(fontWeight: FontWeight.w700)),
                  ),
                ),
              ),
              const SizedBox(height: 10),
              if (_timer > 0)
                Text(
                    context.tr('login.resendIn').replaceFirst('{s}', '$_timer'),
                    style: const TextStyle(color: AppColors.textGrey))
              else
                TextButton(
                  onPressed: _resend,
                  child: Text(context.tr('login.resendOtp'),
                      style: const TextStyle(color: AppColors.primary)),
                ),
              const SizedBox(height: 20),
            ],
          ),
        ),
      ),
    );
  }
}

/// Colours of the login design (9 Dec 2026).
class _LoginLook {
  static const scrim = Color(0xFF0B1117);
  static const green = Color(0xFF00A651);
  static const greenDark = Color(0xFF008443);
  static const greenSoft = Color(0xFFE6F5EC);
  static const greenInk = Color(0xFF003917);
  static const ink = Color(0xFF171923);
  static const inkSoft = Color(0xFF727684);
  static const outline = Color(0xFFD5DCE0);
  static const fieldBg = Color(0xFFF7F9F8);
  static const prefixBg = Color(0xFFEFF3F0);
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
