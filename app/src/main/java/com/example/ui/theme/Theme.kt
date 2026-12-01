package com.example.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable

private val DarkColorScheme =
  darkColorScheme(
    primary = TeamOneOrange,
    onPrimary = LightInkNavy,
    secondary = TeamTwoBlueDark,
    onSecondary = LightInkNavy,
    background = DarkBgNavy,
    onBackground = DarkInkCream,
    surface = DarkSurfaceNavy,
    onSurface = DarkInkCream,
    outline = DarkInkCream,
  )

private val LightColorScheme =
  lightColorScheme(
    primary = TeamOneOrange,
    onPrimary = LightInkNavy,
    secondary = TeamTwoBlueLight,
    onSecondary = LightInkNavy,
    background = LightBgCream,
    onBackground = LightInkNavy,
    surface = LightSurfaceWhite,
    onSurface = LightInkNavy,
    outline = LightInkNavy,
  )

@Composable
fun MyApplicationTheme(
  darkTheme: Boolean = false,
  dynamicColor: Boolean = false,
  content: @Composable () -> Unit,
) {
  val colorScheme = if (darkTheme) DarkColorScheme else LightColorScheme
  MaterialTheme(colorScheme = colorScheme, typography = Typography, content = content)
}
