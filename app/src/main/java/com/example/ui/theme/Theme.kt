package com.example.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable

private val DarkColorScheme =
  darkColorScheme(
    primary = PrimaryPurple,
    onPrimary = PureWhiteSurface,
    secondary = LilacTeamTwo,
    onSecondary = DarkPurpleHeading,
    background = DarkPurpleBg,
    onBackground = DarkTextLight,
    surface = DarkPurpleCard,
    onSurface = DarkTextLight,
  )

private val LightColorScheme =
  lightColorScheme(
    primary = PrimaryPurple,
    onPrimary = PureWhiteSurface,
    secondary = LilacTeamTwo,
    onSecondary = DarkPurpleHeading,
    background = LightLavenderBg,
    onBackground = PrimaryTextLight,
    surface = PureWhiteSurface,
    onSurface = PrimaryTextLight,
    outline = LavenderBorder,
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
